// Shared-table roulette: one wheel for everybody, a betting window, then a spin.
// Every round gets a fresh server seed; its SHA-256 hash is public while bets are open and the seed is
// revealed once the round is settled. Result = HMAC-SHA256(serverSeed, "roulette:<roundId>:0"), the same
// formula as fair.js with clientSeed "roulette" and nonce = round id.
const crypto = require('node:crypto');
const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const limits = require('../limits');
const fair = require('../fair');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, recordBet } = require('./common');

const COLORS = ['red', 'green', 'black'];

function colorOf(slot) {
  if (slot === 0) return 'green';
  return slot <= 7 ? 'red' : 'black';
}
const slotFromFloat = (f) => Math.floor(f * config.roulette.slots);
const rollRound = (serverSeed, roundId) => slotFromFloat(fair.take(serverSeed, 'roulette', roundId, 1)[0]);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS roulette_rounds (
  id INTEGER PRIMARY KEY,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  starts_at INTEGER NOT NULL,        -- epoch ms
  betting_ends_at INTEGER NOT NULL,  -- epoch ms
  slot INTEGER,
  color TEXT,
  jackpot_paid INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'betting' -- betting | settled
);
CREATE TABLE IF NOT EXISTS roulette_bets (
  id INTEGER PRIMARY KEY,
  round_id INTEGER NOT NULL REFERENCES roulette_rounds(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  color TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payout INTEGER NOT NULL DEFAULT 0,
  jackpot INTEGER NOT NULL DEFAULT 0,
  UNIQUE (round_id, user_id, color)
);
CREATE TABLE IF NOT EXISTS roulette_jackpot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  amount INTEGER NOT NULL,
  green_streak INTEGER NOT NULL DEFAULT 0
);
`;

function createRoulette(db, { now = Date.now } = {}) {
  const cfg = config.roulette;
  const bettingMs = cfg.bettingSeconds * 1000;
  const closingMs = (cfg.closingSeconds || 0) * 1000;
  const spinMs = cfg.spinSeconds * 1000;
  db.exec(SCHEMA);
  db.prepare('INSERT OR IGNORE INTO roulette_jackpot (id, amount) VALUES (1, ?)').run(cfg.jackpot.seed);

  const current = () => db.prepare('SELECT * FROM roulette_rounds ORDER BY id DESC LIMIT 1').get();
  const jackpotRow = () => db.prepare('SELECT * FROM roulette_jackpot WHERE id = 1').get();

  function newRound(t) {
    const seed = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO roulette_rounds (server_seed, server_seed_hash, starts_at, betting_ends_at) VALUES (?, ?, ?, ?)')
      .run(seed, fair.sha256(seed), t, t + bettingMs);
  }

  function settle(round) {
    tx(db, () => {
      const slot = rollRound(round.server_seed, round.id);
      const color = colorOf(slot);
      const jp = jackpotRow();
      let pool = jp.amount + cfg.jackpot.dripPerRound;
      let streak = color === 'green' ? jp.green_streak + 1 : 0;
      const bets = db.prepare('SELECT * FROM roulette_bets WHERE round_id = ?').all(round.id);

      // Jackpot: the round that completes the green streak splits the pool between its green bets,
      // pro rata to stake. With no green bets the streak still resets and the pool rolls over.
      const shares = new Map();
      let jackpotPaid = 0;
      if (streak >= cfg.jackpot.streak) {
        streak = 0;
        const green = bets.filter((b) => b.color === 'green');
        const stake = green.reduce((s, b) => s + b.amount, 0);
        if (stake > 0) {
          for (const b of green) {
            const share = Math.floor((pool * b.amount) / stake);
            shares.set(b.id, share);
            jackpotPaid += share;
          }
          pool = cfg.jackpot.seed;
        }
      }

      for (const b of bets) {
        const payout = b.color === color ? b.amount * cfg.payout[b.color] : 0;
        const jackpot = shares.get(b.id) || 0;
        db.prepare('UPDATE roulette_bets SET payout = ?, jackpot = ? WHERE id = ?').run(payout, jackpot, b.id);
        // Bet history row (stake was already taken when the bet was placed). recordBet credits the win.
        const seedId = fair.getActiveSeed(db, b.user_id).id;
        recordBet(db, b.user_id, 'roulette', b.amount, payout, { seedId, nonce: round.id },
          { round: round.id, slot, color, bet: b.color, jackpot, serverSeed: round.server_seed });
        if (jackpot > 0) ledger.post(db, b.user_id, 'jackpot', jackpot, `roulette:${round.id}`);
      }

      db.prepare('UPDATE roulette_jackpot SET amount = ?, green_streak = ? WHERE id = 1').run(pool, streak);
      db.prepare("UPDATE roulette_rounds SET slot = ?, color = ?, jackpot_paid = ?, status = 'settled' WHERE id = ?")
        .run(slot, color, jackpotPaid, round.id);
    });
  }

  // Advances the round state machine. Safe to call as often as you like.
  function tick() {
    const t = now();
    let r = current();
    if (!r) return newRound(t);
    // Betting closes at betting_ends_at; the wheel is settled and spins closingMs later.
    if (r.status === 'betting' && t >= r.betting_ends_at + closingMs) { settle(r); r = current(); }
    if (r.status === 'settled' && t >= r.betting_ends_at + closingMs + spinMs) newRound(t);
  }

  function placeBet(userId, body) {
    const color = body.color;
    if (!COLORS.includes(color)) throw new AppError('Pick red, black or green');
    const amount = parseAmount(body.amount);
    return tx(db, () => {
      const r = current();
      limits.assertNotExcluded(db, userId, 'place bets');
      if (!r || r.status !== 'betting' || now() >= r.betting_ends_at) throw new AppError('Betting is closed, wait for the next round');
      const mine = db.prepare('SELECT color, amount FROM roulette_bets WHERE round_id = ? AND user_id = ?').all(r.id, userId);
      const onColor = mine.find((b) => b.color === color)?.amount || 0;
      if (onColor + amount > config.MAX_BET) throw new AppError(`Maximum bet is ${config.MAX_BET / 100} Coins per color per round`);
      if (bonus.active(db, userId)) {
        // Max bet applies to the whole round, and red+black together would wager the bonus off at no risk.
        const opposite = { red: 'black', black: 'red' }[color];
        if (opposite && mine.some((b) => b.color === opposite)) throw new AppError('You cannot bet red and black in the same round while a bonus is active');
        bonus.checkBet(db, userId, mine.reduce((s, b) => s + b.amount, 0) + amount);
      }
      ledger.post(db, userId, 'bet', -amount, `roulette:${r.id}`);
      bonus.onWager(db, userId, amount, 'roulette');
      db.prepare(`INSERT INTO roulette_bets (round_id, user_id, color, amount) VALUES (?, ?, ?, ?)
        ON CONFLICT (round_id, user_id, color) DO UPDATE SET amount = amount + excluded.amount`).run(r.id, userId, color, amount);
      const contribution = Math.floor((amount * cfg.jackpot.contributionPercent) / 100);
      if (contribution > 0) db.prepare('UPDATE roulette_jackpot SET amount = amount + ? WHERE id = 1').run(contribution);
      return state(userId);
    });
  }

  function displayName(first, last) {
    return `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;
  }

  function state(userId = null) {
    const t = now();
    const r = current();
    const out = {
      serverTime: t,
      bettingSeconds: cfg.bettingSeconds,
      closingSeconds: cfg.closingSeconds || 0,
      spinSeconds: cfg.spinSeconds,
      payout: cfg.payout,
      round: null,
      bets: { red: [], green: [], black: [] },
      history: db.prepare("SELECT id, slot, color FROM roulette_rounds WHERE status = 'settled' ORDER BY id DESC LIMIT 30").all(),
      jackpot: (() => { const j = jackpotRow(); return { amount: j.amount, streak: j.green_streak, needed: cfg.jackpot.streak }; })(),
      lastJackpot: null,
    };
    if (r) {
      const settled = r.status === 'settled';
      out.round = {
        id: r.id, phase: settled ? 'spinning' : t >= r.betting_ends_at ? 'closing' : 'betting', hash: r.server_seed_hash,
        bettingEndsAt: r.betting_ends_at, spinsAt: r.betting_ends_at + closingMs, nextRoundAt: r.betting_ends_at + closingMs + spinMs,
        ...(settled ? { slot: r.slot, color: r.color, serverSeed: r.server_seed, jackpotPaid: r.jackpot_paid } : {}),
      };
      const rows = db.prepare(`SELECT b.id, b.user_id, b.color, b.amount, b.payout, b.jackpot, u.first_name, u.last_name
        FROM roulette_bets b JOIN users u ON u.id = b.user_id WHERE b.round_id = ? ORDER BY b.amount DESC, b.id`).all(r.id);
      for (const b of rows) {
        out.bets[b.color].push({
          id: b.id, name: displayName(b.first_name, b.last_name), amount: b.amount, mine: b.user_id === userId,
          ...(settled ? { payout: b.payout, jackpot: b.jackpot } : {}),
        });
      }
      if (settled && out.history[0]?.id === r.id) out.history.shift(); // don't spoil the spin
    }
    const lj = db.prepare('SELECT id, jackpot_paid FROM roulette_rounds WHERE jackpot_paid > 0 AND status = \'settled\' ORDER BY id DESC LIMIT 1').get();
    if (lj) out.lastJackpot = { round: lj.id, amount: lj.jackpot_paid };
    return out;
  }

  let timer = null;
  const safeTick = () => { try { tick(); } catch (e) { console.error('roulette tick failed:', e); } };
  return {
    tick, placeBet, state,
    start() { if (!timer) { safeTick(); timer = setInterval(safeTick, 250); timer.unref(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}

module.exports = { createRoulette, colorOf, slotFromFloat, rollRound };
