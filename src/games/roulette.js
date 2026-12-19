// Shared-table roulette: one wheel for everybody, a betting window, then a spin.
// Every round gets a fresh server seed; its SHA-256 hash is public while bets are open and the seed is
// revealed once the round is settled. Result = HMAC-SHA256(serverSeed, "roulette:<roundId>:0"), the same
// formula as fair.js with clientSeed "roulette" and nonce = round id.
// Bonus rounds: the second float of the same HMAC decides whether the round is a bonus round (float < bonus.chance).
// It's kept secret while bets are open and shown when betting closes. The wheel and the result formula stay the
// same; only the payouts go up (bonus.payout).
const crypto = require('node:crypto');
const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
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

// Bonus round
const bonusCfg = () => config.roulette.bonus;
const bonusFromSeed = (serverSeed, roundId) => !!bonusCfg() && fair.take(serverSeed, 'roulette', roundId, 2)[1] < bonusCfg().chance;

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
  bonus TEXT,                        -- NULL | 'seed' | 'admin'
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
  green_streak INTEGER NOT NULL DEFAULT 0,
  bonus_pending INTEGER NOT NULL DEFAULT 0  -- an admin asked for the next round to be a bonus round
);
`;

function createRoulette(db, { now = Date.now } = {}) {
  const cfg = config.roulette;
  const bettingMs = cfg.bettingSeconds * 1000;
  const closingMs = (cfg.closingSeconds || 0) * 1000;
  const spinMs = cfg.spinSeconds * 1000;
  db.exec(SCHEMA);
  // Columns added with the bonus round.
  const addCol = (table, name, type) => {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
  };
  addCol('roulette_rounds', 'bonus', 'TEXT');
  addCol('roulette_jackpot', 'bonus_pending', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare('INSERT OR IGNORE INTO roulette_jackpot (id, amount) VALUES (1, ?)').run(cfg.jackpot.seed);

  // The pool never grows past jackpot.maxPool (a pool already above it, e.g. from before the cap, is left as it is).
  const capPool = (next, cur) => (cfg.jackpot.maxPool > 0 ? Math.max(cur, Math.min(next, cfg.jackpot.maxPool)) : next);
  const current = () => db.prepare('SELECT * FROM roulette_rounds ORDER BY id DESC LIMIT 1').get();
  const jackpotRow = () => db.prepare('SELECT * FROM roulette_jackpot WHERE id = 1').get();

  function newRound(t) {
    tx(db, () => {
      const seed = crypto.randomBytes(32).toString('hex');
      const id = Number(db.prepare('INSERT INTO roulette_rounds (server_seed, server_seed_hash, starts_at, betting_ends_at) VALUES (?, ?, ?, ?)')
        .run(seed, fair.sha256(seed), t, t + bettingMs).lastInsertRowid);
      // Decided when the round opens, shown to players only once betting closes. The seed's own trigger wins over an admin's request, which then
      // waits for the next non-bonus round.
      let source = bonusFromSeed(seed, id) ? 'seed' : null;
      if (!source && bonusCfg() && jackpotRow().bonus_pending) {
        source = 'admin';
        db.prepare('UPDATE roulette_jackpot SET bonus_pending = 0 WHERE id = 1').run();
      }
      if (source) db.prepare('UPDATE roulette_rounds SET bonus = ? WHERE id = ?').run(source, id);
    });
  }

  // Admin: make the next round a bonus round. Like any bonus round, players see it once that round's betting closes.
  function triggerBonus() {
    if (!bonusCfg()) throw new AppError('Bonus rounds are turned off');
    db.prepare('UPDATE roulette_jackpot SET bonus_pending = 1 WHERE id = 1').run();
    return { pending: true };
  }
  function cancelBonus() {
    db.prepare('UPDATE roulette_jackpot SET bonus_pending = 0 WHERE id = 1').run();
    return { pending: false };
  }
  const adminState = () => ({ pending: !!jackpotRow().bonus_pending });

  function settle(round) {
    tx(db, () => {
      const isBonus = !!round.bonus;
      const slot = rollRound(round.server_seed, round.id);
      const color = colorOf(slot);
      const pays = isBonus ? bonusCfg().payout : cfg.payout;
      const jp = jackpotRow();
      let pool = capPool(jp.amount + cfg.jackpot.dripPerRound, jp.amount);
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
        const payout = b.color === color ? b.amount * pays[b.color] : 0;
        const jackpot = shares.get(b.id) || 0;
        db.prepare('UPDATE roulette_bets SET payout = ?, jackpot = ? WHERE id = ?').run(payout, jackpot, b.id);
        // Bet history row (stake was already taken when the bet was placed). recordBet credits the win.
        const seedId = fair.getActiveSeed(db, b.user_id).id;
        recordBet(db, b.user_id, 'roulette', b.amount, payout, { seedId, nonce: round.id },
          { round: round.id, slot, color, bet: b.color, jackpot, serverSeed: round.server_seed, ...(isBonus ? { bonus: round.bonus } : {}) });
        if (jackpot > 0) ledger.post(db, b.user_id, 'jackpot', jackpot, `roulette:${round.id}`);
      }

      db.prepare('UPDATE roulette_jackpot SET amount = ?, green_streak = ? WHERE id = 1').run(pool, streak);
      db.prepare("UPDATE roulette_rounds SET slot = ?, color = ?, jackpot_paid = ?, status = 'settled' WHERE id = ?")
        .run(slot, color, jackpotPaid, round.id);
    });
  }

  // Advances the round state machine. Safe to call as often as you like.
  // One transaction, so the state it reads can't change under it, even if two servers tick at once (e.g. a
  // standby that just took over while a request on the old leader was still finishing).
  function tick() { return tx(db, tickOnce); }
  function tickOnce() {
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
      if (bonus.active(db, userId)) {
        // Max bet applies to the whole round, and red+black together would wager the bonus off at no risk.
        const opposite = { red: 'black', black: 'red' }[color];
        if (opposite && mine.some((b) => b.color === opposite)) throw new AppError('You cannot bet red and black in the same round while a bonus is active');
        bonus.checkBet(db, userId, mine.reduce((s, b) => s + b.amount, 0) + amount);
      }
      ledger.post(db, userId, 'bet', -amount, `roulette:${r.id}`);
      bonus.onWager(db, userId, amount, 'roulette');
      vip.onWager(db, userId, amount, 'roulette');
      turnover.onWager(db, userId, amount);
      db.prepare(`INSERT INTO roulette_bets (round_id, user_id, color, amount) VALUES (?, ?, ?, ?)
        ON CONFLICT (round_id, user_id, color) DO UPDATE SET amount = amount + excluded.amount`).run(r.id, userId, color, amount);
      const contribution = Math.floor((amount * cfg.jackpot.contributionPercent) / 100);
      if (contribution > 0) {
        const cur = jackpotRow().amount;
        const next = capPool(cur + contribution, cur);
        if (next !== cur) db.prepare('UPDATE roulette_jackpot SET amount = ? WHERE id = 1').run(next);
      }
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
      bonus: bonusCfg() ? { chance: bonusCfg().chance, payout: bonusCfg().payout } : null,
      round: null,
      bets: { red: [], green: [], black: [] },
      history: db.prepare("SELECT id, slot, color, bonus FROM roulette_rounds WHERE status = 'settled' ORDER BY id DESC LIMIT 30").all(),
      jackpot: (() => { const j = jackpotRow(); return { amount: j.amount, streak: j.green_streak, needed: cfg.jackpot.streak }; })(),
      lastJackpot: null,
    };
    if (r) {
      const settled = r.status === 'settled';
      const phase = settled ? 'spinning' : t >= r.betting_ends_at ? 'closing' : 'betting';
      // A bonus round stays a secret until betting has closed.
      const bonusShown = phase !== 'betting' && r.bonus ? r.bonus : null;
      out.round = {
        id: r.id, bonus: bonusShown, payout: bonusShown ? bonusCfg().payout : cfg.payout, phase, hash: r.server_seed_hash,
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
    // Spins since the last bonus round (settled rounds after it). The round on the wheel right now counts once its
    // result is showing, so the counter doesn't tick over before the wheel stops.
    const lastBonus = db.prepare("SELECT id FROM roulette_rounds WHERE bonus IS NOT NULL AND status = 'settled' ORDER BY id DESC LIMIT 1").get();
    const settledIds = (from) => db.prepare("SELECT COUNT(*) AS n FROM roulette_rounds WHERE status = 'settled' AND id > ?").get(from).n;
    out.spinsSinceBonus = settledIds(lastBonus?.id ?? 0);
    out.lastBonusRound = lastBonus?.id ?? null;
    return out;
  }

  let timer = null;
  const safeTick = () => { try { tick(); } catch (e) { console.error('roulette tick failed:', e); } };
  return {
    tick, placeBet, state, triggerBonus, cancelBonus, adminState,
    start() { if (!timer) { safeTick(); timer = setInterval(safeTick, 250); timer.unref(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}

module.exports = { createRoulette, colorOf, slotFromFloat, rollRound, bonusFromSeed };
