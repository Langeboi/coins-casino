// Mega Roulette: one shared wheel with a fixed pointer. Players bet on a multiplier (1x, 3x, 5x or 50x);
// when the wheel stops on that multiplier the bet wins the multiplier on top of the stake
// (1x pays 1:1 = 2x back, 50x pays 50:1 = 51x back). Dead segments pay nobody.
//
// Rounds work like roulette: a fresh server seed per round, its SHA-256 hash is public while bets are open,
// the seed is revealed once the round is settled.
// Result = floor(HMAC-SHA256(serverSeed, "mega:<roundId>:0")[0..4] / 2^32 * segments), the same formula as
// fair.js with clientSeed "mega" and nonce = round id. The segment index points into WHEEL below.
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

const PICKS = ['1', '3', '5', '50'];

// Builds the wheel from config.mega.counts: 50x at the top (index 0), dead segments and 5x spread evenly,
// and 1x/3x filling the gaps evenly. Same input, same wheel, so the layout is fixed.
function buildWheel(counts) {
  const n = Object.values(counts).reduce((s, c) => s + c, 0);
  const wheel = new Array(n).fill(null);
  const placeSpread = (pick, count, offset) => {
    for (let k = 0; k < count; k++) {
      let i = Math.round(((k + offset) * n) / count) % n;
      while (wheel[i] !== null) i = (i + 1) % n;
      wheel[i] = pick;
    }
  };
  placeSpread('50', counts['50'], 0);
  placeSpread('0', counts['0'], 0.5);
  placeSpread('5', counts['5'], 0.25);
  const free = wheel.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0);
  const threes = counts['3'];
  free.forEach((i, j) => {
    wheel[i] = Math.floor(((j + 1) * threes) / free.length) > Math.floor((j * threes) / free.length) ? '3' : '1';
  });
  return wheel;
}

const WHEEL = buildWheel(config.mega.counts);
const pickOf = (index) => WHEEL[index];
const indexFromFloat = (f) => Math.floor(f * WHEEL.length);
const rollRound = (serverSeed, roundId) => indexFromFloat(fair.take(serverSeed, 'mega', roundId, 1)[0]);
// Total returned per 1 Coin staked: the multiplier plus the stake.
const returnOf = (pick) => Number(pick) + 1;

// Odds and RTP per pick, for the info box and the tests.
function odds() {
  return PICKS.map((p) => {
    const count = WHEEL.filter((s) => s === p).length;
    return { pick: p, count, chance: count / WHEEL.length, returns: returnOf(p), rtp: (count * returnOf(p)) / WHEEL.length };
  });
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mega_rounds (
  id INTEGER PRIMARY KEY,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  starts_at INTEGER NOT NULL,        -- epoch ms
  betting_ends_at INTEGER NOT NULL,  -- epoch ms
  segment INTEGER,                   -- index into the wheel
  pick TEXT,                         -- '0' (miss), '1', '3', '5' or '50' (older rounds may hold '2')
  status TEXT NOT NULL DEFAULT 'betting' -- betting | settled
);
CREATE TABLE IF NOT EXISTS mega_bets (
  id INTEGER PRIMARY KEY,
  round_id INTEGER NOT NULL REFERENCES mega_rounds(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  pick TEXT NOT NULL,
  amount INTEGER NOT NULL,
  payout INTEGER NOT NULL DEFAULT 0,
  UNIQUE (round_id, user_id, pick)
);
`;

function createMega(db, { now = Date.now } = {}) {
  const cfg = config.mega;
  const bettingMs = cfg.bettingSeconds * 1000;
  const closingMs = cfg.closingSeconds * 1000;
  const spinMs = cfg.spinSeconds * 1000;
  db.exec(SCHEMA);

  const current = () => db.prepare('SELECT * FROM mega_rounds ORDER BY id DESC LIMIT 1').get();

  function newRound(t) {
    const seed = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO mega_rounds (server_seed, server_seed_hash, starts_at, betting_ends_at) VALUES (?, ?, ?, ?)')
      .run(seed, fair.sha256(seed), t, t + bettingMs);
  }

  function settle(round) {
    tx(db, () => {
      const segment = rollRound(round.server_seed, round.id);
      const pick = pickOf(segment);
      for (const b of db.prepare('SELECT * FROM mega_bets WHERE round_id = ?').all(round.id)) {
        const payout = b.pick === pick ? b.amount * returnOf(b.pick) : 0;
        db.prepare('UPDATE mega_bets SET payout = ? WHERE id = ?').run(payout, b.id);
        // Bet history row (the stake was taken when the bet was placed). recordBet credits the win.
        const seedId = fair.getActiveSeed(db, b.user_id).id;
        recordBet(db, b.user_id, 'mega', b.amount, payout, { seedId, nonce: round.id },
          { round: round.id, segment, result: pick, bet: b.pick, multiplier: payout ? returnOf(b.pick) : 0, serverSeed: round.server_seed });
      }
      db.prepare("UPDATE mega_rounds SET segment = ?, pick = ?, status = 'settled' WHERE id = ?").run(segment, pick, round.id);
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
    if (r.status === 'betting' && t >= r.betting_ends_at + closingMs) { settle(r); r = current(); }
    if (r.status === 'settled' && t >= r.betting_ends_at + closingMs + spinMs) newRound(t);
  }

  function placeBet(userId, body) {
    const pick = String(body.pick ?? '');
    if (!PICKS.includes(pick)) throw new AppError('Pick 1x, 3x, 5x or 50x');
    const amount = parseAmount(body.amount);
    return tx(db, () => {
      const r = current();
      limits.assertNotExcluded(db, userId, 'place bets');
      if (!r || r.status !== 'betting' || now() >= r.betting_ends_at) throw new AppError('Betting is closed, wait for the next round');
      if (bonus.active(db, userId)) {
        // The bonus max bet applies to the whole round, not to each multiplier.
        const mine = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM mega_bets WHERE round_id = ? AND user_id = ?').get(r.id, userId).s;
        bonus.checkBet(db, userId, mine + amount);
      }
      ledger.post(db, userId, 'bet', -amount, `mega:${r.id}`);
      bonus.onWager(db, userId, amount, 'mega');
      vip.onWager(db, userId, amount, 'mega');
      turnover.onWager(db, userId, amount);
      db.prepare(`INSERT INTO mega_bets (round_id, user_id, pick, amount) VALUES (?, ?, ?, ?)
        ON CONFLICT (round_id, user_id, pick) DO UPDATE SET amount = amount + excluded.amount`).run(r.id, userId, pick, amount);
      return state(userId);
    });
  }

  const displayName = (first, last) => `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;

  function state(userId = null) {
    const t = now();
    const r = current();
    const out = {
      serverTime: t,
      bettingSeconds: cfg.bettingSeconds,
      closingSeconds: cfg.closingSeconds,
      spinSeconds: cfg.spinSeconds,
      wheel: WHEEL,
      odds: odds(),
      round: null,
      bets: Object.fromEntries(PICKS.map((p) => [p, []])),
      history: db.prepare("SELECT id, segment, pick FROM mega_rounds WHERE status = 'settled' ORDER BY id DESC LIMIT 30").all(),
      // Rounds since 50x last hit (counts the round that is spinning now only once it has stopped on the client).
      sinceTop: null,
    };
    const lastTop = db.prepare("SELECT id FROM mega_rounds WHERE status = 'settled' AND pick = '50' ORDER BY id DESC LIMIT 1").get();
    if (r) {
      const settled = r.status === 'settled';
      out.round = {
        id: r.id, phase: settled ? 'spinning' : t >= r.betting_ends_at ? 'closing' : 'betting', hash: r.server_seed_hash,
        bettingEndsAt: r.betting_ends_at, spinsAt: r.betting_ends_at + closingMs, nextRoundAt: r.betting_ends_at + closingMs + spinMs,
        ...(settled ? { segment: r.segment, pick: r.pick, serverSeed: r.server_seed } : {}),
      };
      const rows = db.prepare(`SELECT b.id, b.user_id, b.pick, b.amount, b.payout, u.first_name, u.last_name
        FROM mega_bets b JOIN users u ON u.id = b.user_id WHERE b.round_id = ? ORDER BY b.amount DESC, b.id`).all(r.id);
      for (const b of rows) {
        out.bets[b.pick].push({
          id: b.id, name: displayName(b.first_name, b.last_name), amount: b.amount, mine: b.user_id === userId,
          ...(settled ? { payout: b.payout } : {}),
        });
      }
      if (settled && out.history[0]?.id === r.id) out.history.shift(); // don't spoil the spin
    }
    // Counted from the history the client is allowed to see, so it doesn't spoil a 50x mid-spin either.
    const shownLatest = out.history[0]?.id;
    if (shownLatest) {
      const top = lastTop && lastTop.id <= shownLatest ? lastTop.id
        : db.prepare("SELECT id FROM mega_rounds WHERE status = 'settled' AND pick = '50' AND id <= ? ORDER BY id DESC LIMIT 1").get(shownLatest)?.id;
      out.sinceTop = top ? shownLatest - top : db.prepare("SELECT COUNT(*) AS n FROM mega_rounds WHERE status = 'settled' AND id <= ?").get(shownLatest).n;
    }
    return out;
  }

  let timer = null;
  const safeTick = () => { try { tick(); } catch (e) { console.error('mega roulette tick failed:', e); } };
  return {
    tick, placeBet, state,
    start() { if (!timer) { safeTick(); timer = setInterval(safeTick, 250); timer.unref(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}

module.exports = { createMega, buildWheel, WHEEL, PICKS, pickOf, indexFromFloat, rollRound, returnOf, odds };
