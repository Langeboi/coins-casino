const config = require('../config');
const fair = require('../fair');
const ledger = require('../ledger');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet } = require('./common');

// P(crash >= m) = (1 - houseEdge) / m. Floors to 2 decimals.
function crashPoint(f) {
  const { houseEdge, maxMultiplier } = config.crash;
  const m = Math.floor((100 * (1 - houseEdge)) / (1 - f)) / 100;
  return Math.min(Math.max(1, m), maxMultiplier);
}

// Live round timing, owned by the server: the multiplier is e^(growth * ms since start), floored to 2 decimals.
// With growth 0.00007 the round hits 2x after ~9.9 s and 10x after ~33 s.
const growth = () => config.crash.growthPerMs;
const multiplierAt = (ms) => Math.floor(100 * Math.exp(growth() * Math.max(0, ms))) / 100;
// First ms at which the floored multiplier shows m.
const msToReach = (m) => (m <= 1 ? 0 : Math.ceil(Math.log(m) / growth()));

const parseTarget = (v) => {
  if (v === undefined || v === null || v === '' || v === 0 || v === '0') return null;
  const t = Math.floor(Number(v) * 100) / 100;
  if (!Number.isFinite(t) || t < 1.01 || t > config.crash.maxMultiplier) throw new AppError(`Auto cash-out must be between 1.01x and ${config.crash.maxMultiplier}x`);
  return t;
};

// The crash point is never stored while the round runs: it is recomputed from the bet's seed and nonce.
function pointFor(db, bet) {
  const seed = db.prepare('SELECT server_seed, client_seed FROM seeds WHERE id = ?').get(bet.seed_id);
  return crashPoint(fair.take(seed.server_seed, seed.client_seed, bet.nonce, 1)[0]);
}

function view(bet, now = Date.now()) {
  const r = JSON.parse(bet.result);
  const base = { betId: bet.id, amount: bet.amount, autoCashout: r.autoCashout ?? null, nonce: bet.nonce, growthPerMs: growth() };
  if (bet.status === 'active') return { ...base, status: 'active', elapsedMs: now - r.startedAt };
  return { ...base, status: 'settled', crashPoint: r.crashPoint, cashedOutAt: r.cashedOutAt ?? null, payout: bet.payout, crashMs: msToReach(r.crashPoint) };
}

function finish(db, bet, point, cashedOutAt) {
  const r = JSON.parse(bet.result);
  // Integer maths: amount x (multiplier in hundredths) / 100, so 1.13x of 100 is 113, not 112.99.
  const payout = cashedOutAt ? Math.floor((bet.amount * Math.round(cashedOutAt * 100)) / 100) : 0;
  const result = JSON.stringify({ ...r, crashPoint: point, cashedOutAt });
  db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, result, bet.id);
  if (payout > 0) ledger.post(db, bet.user_id, 'win', payout, `crash:${bet.id}`);
  return { ...bet, status: 'settled', payout, result };
}

// Settles a running round if it has already crashed or hit its auto cash-out. Inside a transaction.
function settleIfDone(db, bet, now = Date.now()) {
  if (bet.status !== 'active') return bet;
  const r = JSON.parse(bet.result);
  const point = pointFor(db, bet);
  const elapsed = now - r.startedAt;
  if (r.autoCashout && r.autoCashout <= point && elapsed >= msToReach(r.autoCashout)) return finish(db, bet, point, r.autoCashout);
  if (elapsed >= msToReach(point)) return finish(db, bet, point, null);
  return bet;
}

// Ms until a running round settles on its own (crash or auto cash-out). Used to answer long-polls on time.
function msUntilDone(db, bet, now = Date.now()) {
  const r = JSON.parse(bet.result);
  const point = pointFor(db, bet);
  const end = r.autoCashout && r.autoCashout <= point ? msToReach(r.autoCashout) : msToReach(point);
  return Math.max(0, end - (now - r.startedAt));
}

const activeBet = (db, userId) => db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'crash' AND status = 'active'").get(userId);
const getBet = (db, userId, betId) => {
  const bet = db.prepare("SELECT * FROM bets WHERE id = ? AND user_id = ? AND game = 'crash'").get(Number(betId), userId);
  if (!bet) throw new AppError('Round not found', 404);
  return bet;
};

function settleExpired(db, userId) {
  return tx(db, () => {
    const bet = activeBet(db, userId);
    return bet ? settleIfDone(db, bet) : null;
  });
}

// Background sweep so auto cash-outs and crashes settle even when the player closed the page.
function sweep(db) {
  if (!db.prepare("SELECT 1 FROM bets WHERE game = 'crash' AND status = 'active' LIMIT 1").get()) return 0;
  return tx(db, () => {
    let n = 0;
    for (const bet of db.prepare("SELECT * FROM bets WHERE game = 'crash' AND status = 'active'").all()) {
      if (settleIfDone(db, bet).status === 'settled') n++;
    }
    return n;
  });
}

function start(db, userId, body) {
  const amount = parseAmount(body.amount);
  const autoCashout = parseTarget(body.autoCashout ?? body.cashout);
  return tx(db, () => {
    const running = activeBet(db, userId);
    if (running && settleIfDone(db, running).status === 'active') throw new AppError('Your current round is still running');
    const roll = placeBet(db, userId, 'crash', amount);
    const betId = recordBet(db, userId, 'crash', amount, 0, roll, { autoCashout, startedAt: Date.now() }, 'active');
    const bet = db.prepare('SELECT * FROM bets WHERE id = ?').get(betId);
    // A 1.00x crash (or anything settled at t=0) is returned already settled.
    return view(settleIfDone(db, bet));
  });
}

function cashout(db, userId, body) {
  return tx(db, () => {
    const now = Date.now();
    const bet = settleIfDone(db, getBet(db, userId, body.betId), now);
    if (bet.status !== 'active') return view(bet, now); // already crashed or auto-cashed: report that
    const r = JSON.parse(bet.result);
    const m = multiplierAt(now - r.startedAt);
    return view(finish(db, bet, pointFor(db, bet), m), now);
  });
}

function round(db, userId, betId) {
  return tx(db, () => view(settleIfDone(db, getBet(db, userId, betId))));
}

function status(db, userId) {
  const active = settleExpired(db, userId);
  const history = db.prepare("SELECT result FROM bets WHERE user_id = ? AND game = 'crash' AND status = 'settled' ORDER BY id DESC LIMIT 20").all(userId)
    .map((b) => JSON.parse(b.result).crashPoint);
  return { active: active && active.status === 'active' ? view(active) : null, history, growthPerMs: growth() };
}

module.exports = { start, cashout, round, status, sweep, settleExpired, msUntilDone, getBet, crashPoint, multiplierAt, msToReach };
