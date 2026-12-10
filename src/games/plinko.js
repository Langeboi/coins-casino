const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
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

function play(db, userId, body) {
  const amount = parseAmount(body.amount);
  const b = board(body.mode, body.risk, body.rows);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'plinko', amount);
    const { path, slot } = drop(roll.floats(b.rows));
    const multiplier = b.multipliers[slot];
    const payout = Math.floor(amount * multiplier);
    const result = { mode: b.mode, risk: b.risk, rows: b.rows, path, slot, multiplier };
    const betId = recordBet(db, userId, 'plinko', amount, payout, roll, result);
    return { betId, ...result, win: payout > amount, payout, nonce: roll.nonce };
  });
}

// All boards, for the front end.
function boards() {
  const out = { normal: {}, extreme: board('extreme') };
  for (const r of config.plinko.rows) for (const risk of RISKS) (out.normal[r] ||= {})[risk] = board('normal', risk, r).multipliers;
  return out;
}

module.exports = { play, board, drop, fullTable, boards };
