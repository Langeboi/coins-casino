const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const ledger = require('../ledger');
const { parseAmount, placeBet, recordBet } = require('./common');

// Roll is 0.00-99.99 (10,000 equally likely outcomes).
const rollFromFloat = (f) => Math.floor(f * 10000) / 100;

// Validates a bet and returns its win chance (in %) and multiplier. Works in hundredths to avoid float drift.
function odds(direction, target) {
  if (!['over', 'under'].includes(direction)) throw new AppError('Pick roll over or roll under');
  const t = Math.round(Number(target) * 100);
  if (!Number.isFinite(t) || t < 1 || t > 9998) throw new AppError('Target must be between 0.01 and 99.98');
  const winning = direction === 'under' ? t : 9999 - t; // under: rolls 0..t-1, over: rolls t+1..9999
  const chance = winning / 100;
  const { houseEdge, minChance, maxChance } = config.dice;
  if (chance < minChance || chance > maxChance) throw new AppError(`Win chance must be between ${minChance}% and ${maxChance}%`);
  const multiplier = Math.floor(((1 - houseEdge) * 100 / chance) * 10000 + 1e-9) / 10000;
  return { target: t / 100, chance, multiplier };
}

function play(db, userId, body) {
  const amount = parseAmount(body.amount);
  const direction = body.direction;
  const { target, chance, multiplier } = odds(direction, body.target);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'dice', amount);
    const value = rollFromFloat(roll.floats(1)[0]);
    const win = direction === 'under' ? value < target : value > target;
    const payout = win ? Math.floor(amount * multiplier) : 0;
    const betId = recordBet(db, userId, 'dice', amount, payout, roll, { roll: value, direction, target, chance, multiplier });
    return { betId, roll: value, direction, target, chance, multiplier, win, payout, nonce: roll.nonce, balance: ledger.balance(db, userId) };
  });
}

module.exports = { play, odds, rollFromFloat };
