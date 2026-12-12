// Limbo: pick a target multiplier, then one float f gives the result (1 - houseEdge) / (1 - f), rounded down to
// 0.01x (at least 1.00x, at most maxTarget). You win target x stake when the result reaches the target, so the
// win chance is 94% / target and every target returns 94%.
const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const ledger = require('../ledger');
const { parseAmount, placeBet, recordBet } = require('./common');

const cfg = () => config.limbo;

function resultFromFloat(f) {
  const { houseEdge, maxTarget } = cfg();
  const r = Math.floor(((1 - houseEdge) / (1 - f)) * 100 + 1e-7) / 100;
  return Math.min(maxTarget, Math.max(1, r));
}

function parseTarget(v) {
  const { minTarget, maxTarget } = cfg();
  const t = Math.round(Number(v) * 100) / 100;
  if (!Number.isFinite(t) || t < minTarget || t > maxTarget) throw new AppError(`Target must be between ${minTarget}x and ${maxTarget.toLocaleString('en-US')}x`);
  return t;
}

const winChance = (target) => Math.round(((1 - cfg().houseEdge) * 100 / target) * 1e6) / 1e6; // percent

function play(db, userId, body) {
  const amount = parseAmount(body.amount);
  const target = parseTarget(body.target);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'limbo', amount);
    const result = resultFromFloat(roll.floats(1)[0]);
    const win = result >= target;
    const payout = win ? Math.floor(amount * target) : 0;
    const chance = winChance(target);
    const betId = recordBet(db, userId, 'limbo', amount, payout, roll, { target, result, chance });
    return { betId, target, result, chance, win, payout, nonce: roll.nonce, balance: ledger.balance(db, userId) };
  });
}

module.exports = { play, resultFromFloat, parseTarget, winChance };
