const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet } = require('./common');

function colorOf(slot) {
  if (slot === 0) return 'green';
  return slot <= 7 ? 'red' : 'black';
}
const slotFromFloat = (f) => Math.floor(f * config.roulette.slots);

function play(db, userId, body) {
  const color = body.color;
  if (!['red', 'black', 'green'].includes(color)) throw new AppError('Pick red, black or green');
  const amount = parseAmount(body.amount);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'roulette', amount);
    const slot = slotFromFloat(roll.floats(1)[0]);
    const landed = colorOf(slot);
    const payout = landed === color ? amount * config.roulette.payout[color] : 0;
    const betId = recordBet(db, userId, 'roulette', amount, payout, roll, { slot, color: landed, bet: color });
    return { betId, slot, color: landed, win: payout > 0, payout, nonce: roll.nonce };
  });
}

module.exports = { play, colorOf, slotFromFloat };
