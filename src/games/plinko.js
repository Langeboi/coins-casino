const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const ledger = require('../ledger');
const { parseAmount, placeBet, recordBet } = require('./common');

const RISKS = ['easy', 'normal', 'hard'];

// Expands a half table (edge -> center) into the full row of rows+1 multipliers.
function fullTable(half, rows) {
  return Array.from({ length: rows + 1 }, (_, i) => half[Math.min(i, rows - i)]);
}

function board(mode, risk, rows) {
  const cfg = config.plinko;
  if (mode === 'extreme') return { mode, risk: 'extreme', rows: cfg.extreme.rows, multipliers: fullTable(cfg.extreme.table, cfg.extreme.rows) };
  if (mode !== undefined && mode !== 'normal') throw new AppError('Mode must be normal or extreme');
  if (!RISKS.includes(risk)) throw new AppError('Risk must be easy, normal or hard');
  const r = Number(rows);
  if (!cfg.rows.includes(r)) throw new AppError(`Rows must be one of ${cfg.rows.join(', ')}`);
  return { mode: 'normal', risk, rows: r, multipliers: fullTable(cfg.tables[r][risk], r) };
}

// One float per row: < 0.5 bounces left, otherwise right. The slot is the number of right bounces.
function drop(floats) {
  const path = floats.map((f) => (f < 0.5 ? 0 : 1));
  return { path, slot: path.reduce((a, b) => a + b, 0) };
}

function dropOne(db, userId, amount, b) {
  const roll = placeBet(db, userId, 'plinko', amount);
  const { path, slot } = drop(roll.floats(b.rows));
  const multiplier = b.multipliers[slot];
  const payout = Math.floor(amount * multiplier);
  const result = { mode: b.mode, risk: b.risk, rows: b.rows, path, slot, multiplier };
  const betId = recordBet(db, userId, 'plinko', amount, payout, roll, result);
  return { betId, ...result, win: payout > amount, payout, nonce: roll.nonce };
}

// Drops one ball, or `count` balls (each its own bet) in one all-or-nothing transaction.
function play(db, userId, body) {
  const amount = parseAmount(body.amount);
  const b = board(body.mode, body.risk, body.rows);
  if (body.count === undefined) return tx(db, () => ({ ...dropOne(db, userId, amount, b), balance: ledger.balance(db, userId) }));
  const count = Number(body.count);
  const max = config.plinko.maxBalls;
  if (!Number.isInteger(count) || count < 1 || count > max) throw new AppError(`Balls must be a whole number from 1 to ${max}`);
  return tx(db, () => {
    if (ledger.balance(db, userId) < amount * count) throw new AppError(`Not enough balance for ${count} balls`);
    const drops = Array.from({ length: count }, () => dropOne(db, userId, amount, b));
    return { drops, amount, totalBet: amount * count, totalPayout: drops.reduce((a, d) => a + d.payout, 0), balance: ledger.balance(db, userId) };
  });
}

// All boards, for the front end.
function boards() {
  const out = { normal: {}, extreme: board('extreme'), maxBalls: config.plinko.maxBalls };
  for (const r of config.plinko.rows) for (const risk of RISKS) (out.normal[r] ||= {})[risk] = board('normal', risk, r).multipliers;
  return out;
}

module.exports = { play, board, drop, fullTable, boards };
