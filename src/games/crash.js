// Shared-table crash: one rocket for everybody, like the roulette wheel.
// The moment a round crashes the next one opens for bets: the crashed screen stays up for
// config.crash.bettingSeconds while everyone bets, then the rocket launches and climbs to its crash point.
//
// Provably fair: each round gets a fresh server seed whose SHA-256 hash is public from the moment
// betting opens. The seed is revealed once the round has crashed.
// Crash point = crashPoint(HMAC-SHA256(serverSeed, "crash:<roundId>:0")), the fair.js formula with
// clientSeed "crash" and nonce = round id. The crash point is never sent to anyone before the crash.
const crypto = require('node:crypto');
const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
const limits = require('../limits');
const fair = require('../fair');
const { tx } = require('../db');
const bus = require('../bus');
const { AppError } = require('../errors');
const { parseAmount } = require('./common');

// P(crash >= m) = (1 - houseEdge) / m. Floors to 2 decimals.
function crashPoint(f) {
  const { houseEdge, maxMultiplier } = config.crash;
  const m = Math.floor((100 * (1 - houseEdge)) / (1 - f)) / 100;
  return Math.min(Math.max(1, m), maxMultiplier);
}
const roundPoint = (serverSeed, roundId) => crashPoint(fair.take(serverSeed, 'crash', roundId, 1)[0]);

// The multiplier is e^(growth * ms since the round started), floored to 2 decimals.
// With growth 0.00007 the round hits 2x after ~9.9 s and 10x after ~33 s.
const growth = () => config.crash.growthPerMs;
const multiplierAt = (ms) => Math.floor(100 * Math.exp(growth() * Math.max(0, ms))) / 100;
// First ms at which the floored multiplier shows m.
const msToReach = (m) => (m <= 1 ? 0 : Math.ceil(Math.log(m) / growth()));
// Integer maths: amount x (multiplier in hundredths) / 100, so 1.13x of 100 is 113, not 112.99.
const payoutFor = (amount, m) => Math.floor((amount * Math.round(m * 100)) / 100);

const parseTarget = (v) => {
  if (v === undefined || v === null || v === '' || v === 0 || v === '0') return null;
  const t = Math.floor(Number(v) * 100) / 100;
  if (!Number.isFinite(t) || t < 1.01 || t > config.crash.maxMultiplier) throw new AppError(`Auto cash-out must be between 1.01x and ${config.crash.maxMultiplier}x`);
  return t;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS crash_rounds (
  id INTEGER PRIMARY KEY,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  betting_ends_at INTEGER NOT NULL,  -- epoch ms; the rocket launches at this moment
  crash_point REAL,                  -- filled in when the round crashes
  crashed_at INTEGER,                -- epoch ms
  status TEXT NOT NULL DEFAULT 'betting' -- betting | running | crashed
);
CREATE TABLE IF NOT EXISTS crash_bets (
  id INTEGER PRIMARY KEY,
  round_id INTEGER NOT NULL REFERENCES crash_rounds(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  auto_cashout REAL,
  cashed_out_at REAL,
  payout INTEGER NOT NULL DEFAULT 0,
  settled INTEGER NOT NULL DEFAULT 0, -- 1 once cashed out or crashed (the win is credited right then)
  bet_id INTEGER,                    -- row in bets, written when the round crashes
  UNIQUE (round_id, user_id)
);
`;

const displayName = (first, last) => `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;

function createCrash(db, { now = Date.now } = {}) {
  const cfg = config.crash;
  db.exec(SCHEMA);
  settleLegacy(db);

  const current = () => db.prepare('SELECT * FROM crash_rounds ORDER BY id DESC LIMIT 1').get();
  const pointOf = (r) => roundPoint(r.server_seed, r.id);
  const crashAtOf = (r) => r.betting_ends_at + msToReach(pointOf(r));
  const bettingMs = () => cfg.bettingSeconds * 1000;

  // Long-poll support: every change bumps the version and wakes the waiting requests (on every server, see bus.js).
  const feed = bus.feed('crash');
  const changed = () => feed.changed();
  const waitForChange = (since, maxMs) => feed.wait(since, maxMs);

  function newRound(t) {
    const seed = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO crash_rounds (server_seed, server_seed_hash, betting_ends_at) VALUES (?, ?, ?)')
      .run(seed, fair.sha256(seed), t + bettingMs());
    changed();
  }

  // Pays a bet at multiplier m (or settles it as lost when m is null). Inside a transaction.
  // The win is credited at once; the bet history row is written when the round crashes, so it can carry
  // the crash point and seed without ever showing them early (settled bets rows are final).
  function settleBet(r, b, m) {
    const payout = m ? payoutFor(b.amount, m) : 0;
    if (payout > 0) ledger.post(db, b.user_id, 'win', payout, `crash:round:${r.id}`);
    db.prepare('UPDATE crash_bets SET cashed_out_at = ?, payout = ?, settled = 1 WHERE id = ?').run(m, payout, b.id);
  }

  // Auto cash-outs whose target was reached by time t (and before the crash).
  function settleAutos(r, t) {
    const point = pointOf(r);
    const elapsed = Math.min(t, crashAtOf(r)) - r.betting_ends_at;
    const due = db.prepare('SELECT * FROM crash_bets WHERE round_id = ? AND settled = 0 AND auto_cashout IS NOT NULL AND auto_cashout <= ?').all(r.id, point)
      .filter((b) => msToReach(b.auto_cashout) <= elapsed);
    for (const b of due) settleBet(r, b, b.auto_cashout);
    return due.length;
  }

  function crash(r) {
    tx(db, () => {
      const point = pointOf(r);
      settleAutos(r, Infinity);
      for (const b of db.prepare('SELECT * FROM crash_bets WHERE round_id = ? AND settled = 0').all(r.id)) settleBet(r, b, null);
      // Now the crash point and seed can go public: one bet history row per player (the stake was taken
      // when the bet was placed and any win credited at the cash-out, so no ledger entries here).
      for (const b of db.prepare('SELECT * FROM crash_bets WHERE round_id = ?').all(r.id)) {
        const seedId = fair.getActiveSeed(db, b.user_id).id;
        const result = { round: r.id, autoCashout: b.auto_cashout, cashedOutAt: b.cashed_out_at, crashPoint: point, serverSeed: r.server_seed };
        const betId = db.prepare("INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status) VALUES (?, 'crash', ?, ?, ?, ?, ?, 'settled')")
          .run(b.user_id, b.amount, b.payout, seedId, r.id, JSON.stringify(result)).lastInsertRowid;
        db.prepare('UPDATE crash_bets SET bet_id = ? WHERE id = ?').run(Number(betId), b.id);
      }
      db.prepare("UPDATE crash_rounds SET status = 'crashed', crash_point = ?, crashed_at = ? WHERE id = ?").run(point, crashAtOf(r), r.id);
    });
    changed();
  }

  // Advances the round state machine. Safe to call as often as you like.
  // One transaction, so the state it reads can't change under it, even if two servers tick at once (e.g. a
  // standby that just took over while a request on the old leader was still finishing).
  function tick() { return tx(db, tickOnce); }
  function tickOnce() {
    const t = now();
    let r = current();
    if (!r) return newRound(t);
    if (r.status === 'betting' && t >= r.betting_ends_at) {
      db.prepare("UPDATE crash_rounds SET status = 'running' WHERE id = ?").run(r.id);
      r = current();
      changed();
    }
    if (r.status === 'running') {
      if (t >= crashAtOf(r)) { crash(r); r = current(); } else if (tx(db, () => settleAutos(r, t))) changed();
    }
    // The next round's betting window starts at the crash. A round that crashed long ago (server was
    // down) opens the next window now instead, so it isn't already over.
    if (r.status === 'crashed') newRound(t - r.crashed_at < 1000 ? r.crashed_at : t);
  }

  // When the next thing happens (launch, an auto cash-out, the crash, the next round).
  function nextEventAt() {
    const r = current();
    if (!r) return now();
    if (r.status === 'betting') return r.betting_ends_at;
    if (r.status === 'crashed') return now();
    const point = pointOf(r);
    const auto = db.prepare('SELECT MIN(auto_cashout) AS m FROM crash_bets WHERE round_id = ? AND settled = 0 AND auto_cashout <= ?').get(r.id, point).m;
    return Math.min(crashAtOf(r), auto ? r.betting_ends_at + msToReach(auto) : Infinity);
  }

  function placeBet(userId, body) {
    const amount = parseAmount(body.amount);
    const autoCashout = parseTarget(body.autoCashout ?? body.cashout);
    return tx(db, () => {
      const r = current();
      limits.assertNotExcluded(db, userId, 'place bets');
      if (!r || r.status !== 'betting' || now() >= r.betting_ends_at) throw new AppError('Betting is closed, wait for the next round');
      if (db.prepare('SELECT 1 FROM crash_bets WHERE round_id = ? AND user_id = ?').get(r.id, userId)) throw new AppError('You already have a bet in this round');
      bonus.checkBet(db, userId, amount);
      ledger.post(db, userId, 'bet', -amount, `crash:round:${r.id}`);
      bonus.onWager(db, userId, amount, 'crash');
      vip.onWager(db, userId, amount, 'crash');
      turnover.onWager(db, userId, amount);
      db.prepare('INSERT INTO crash_bets (round_id, user_id, amount, auto_cashout) VALUES (?, ?, ?, ?)').run(r.id, userId, amount, autoCashout);
      changed();
      return state(userId);
    });
  }

  function cashout(userId) {
    const out = tx(db, () => {
      const t = now();
      const r = current();
      if (!r || r.status === 'betting') throw new AppError('The round has not started yet');
      const b = db.prepare('SELECT * FROM crash_bets WHERE round_id = ? AND user_id = ?').get(r.id, userId);
      if (!b) throw new AppError('You have no bet in this round');
      if (b.settled) throw new AppError(b.cashed_out_at ? `Already cashed out at ${b.cashed_out_at.toFixed(2)}x` : 'The round crashed');
      if (r.status !== 'running' || t >= crashAtOf(r)) return null; // too late: let tick() settle the crash
      let m = multiplierAt(t - r.betting_ends_at);
      // An auto cash-out that was due already happened at its own target.
      if (b.auto_cashout && b.auto_cashout <= m) m = b.auto_cashout;
      settleBet(r, b, m);
      return m;
    });
    if (out === null) { tick(); throw new AppError('Too late, the round crashed'); }
    changed();
    return state(userId);
  }

  function state(userId = null) {
    const t = now();
    const r = current();
    const out = {
      version: feed.version,
      serverTime: t,
      bettingSeconds: cfg.bettingSeconds,
      growthPerMs: growth(),
      round: null,
      bets: [],
      me: null,
      lastCrash: null, // the round before this one: shown as the crashed screen while bets are open
      history: db.prepare("SELECT id, crash_point AS crashPoint FROM crash_rounds WHERE status = 'crashed' ORDER BY id DESC LIMIT 20").all(),
    };
    if (!r) return out;
    out.round = { id: r.id, phase: r.status, hash: r.server_seed_hash, bettingEndsAt: r.betting_ends_at, startedAt: r.betting_ends_at };
    const last = db.prepare("SELECT * FROM crash_rounds WHERE status = 'crashed' AND id < ? ORDER BY id DESC LIMIT 1").get(r.id);
    if (last) {
      const mine = userId != null ? db.prepare('SELECT * FROM crash_bets WHERE round_id = ? AND user_id = ?').get(last.id, userId) : null;
      out.lastCrash = {
        id: last.id, crashPoint: last.crash_point, startedAt: last.betting_ends_at, crashedAt: last.crashed_at, serverSeed: last.server_seed, hash: last.server_seed_hash,
        me: mine ? { amount: mine.amount, cashedOutAt: mine.cashed_out_at, payout: mine.payout, autoCashout: mine.auto_cashout } : null,
      };
    }
    const rows = db.prepare(`SELECT b.*, u.first_name, u.last_name FROM crash_bets b JOIN users u ON u.id = b.user_id
      WHERE b.round_id = ? ORDER BY b.amount DESC, b.id`).all(r.id);
    for (const b of rows) {
      const mine = b.user_id === userId;
      const settled = !!b.settled;
      // Others' auto cash-out targets stay private; a cash-out shows once it has happened.
      const view = { name: displayName(b.first_name, b.last_name), amount: b.amount, mine, cashedOutAt: b.cashed_out_at, payout: settled ? b.payout : null };
      out.bets.push(view);
      if (mine) out.me = { ...view, autoCashout: b.auto_cashout, settled };
    }
    return out;
  }

  let timer = null;
  let running = false;
  function loop() {
    try { tick(); } catch (e) { console.error('crash tick failed:', e); }
    if (!running) return;
    // Wake exactly at the next event, but at least every 250 ms.
    const wait = Math.max(5, Math.min(250, nextEventAt() - now()));
    timer = setTimeout(loop, wait);
    timer.unref?.();
  }
  return {
    tick, placeBet, cashout, state, waitForChange,
    get version() { return feed.version; },
    start() { if (!running) { running = true; loop(); } },
    stop() { running = false; clearTimeout(timer); timer = null; },
  };
}

// Single-player rounds from before shared rounds lived in `bets` with status 'active'. Settle any left
// over from the old version the way it would have: auto cash-out paid if it was under the crash point.
function settleLegacy(db) {
  const rows = db.prepare("SELECT * FROM bets WHERE game = 'crash' AND status = 'active'").all();
  if (!rows.length) return;
  tx(db, () => {
    for (const bet of rows) {
      const r = JSON.parse(bet.result);
      const seed = db.prepare('SELECT server_seed, client_seed FROM seeds WHERE id = ?').get(bet.seed_id);
      const point = crashPoint(fair.take(seed.server_seed, seed.client_seed, bet.nonce, 1)[0]);
      const cashedOutAt = r.autoCashout && r.autoCashout <= point ? r.autoCashout : null;
      const payout = cashedOutAt ? payoutFor(bet.amount, cashedOutAt) : 0;
      db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify({ ...r, crashPoint: point, cashedOutAt }), bet.id);
      if (payout > 0) ledger.post(db, bet.user_id, 'win', payout, `crash:${bet.id}`);
    }
  });
}

module.exports = { createCrash, crashPoint, roundPoint, multiplierAt, msToReach, payoutFor };
