const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet } = require('./common');

// P(crash >= m) = (1 - houseEdge) / m. Floors to 2 decimals.
function crashPoint(f) {
  const { houseEdge, maxMultiplier } = config.crash;
  const m = Math.floor((100 * (1 - houseEdge)) / (1 - f)) / 100;
  return Math.min(Math.max(1, m), maxMultiplier);
}

// MVP crash: single player, the player sets an auto cash-out before the round.
// A shared live round over WebSockets is the next step (see README).
function play(db, userId, body) {
  const amount = parseAmount(body.amount);
  const target = Math.floor(Number(body.cashout) * 100) / 100;
  if (!Number.isFinite(target) || target < 1.01 || target > config.crash.maxMultiplier) throw new AppError(`Cash-out must be between 1.01x and ${config.crash.maxMultiplier}x`);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'crash', amount);
    const point = crashPoint(roll.floats(1)[0]);
    const win = point >= target;
    const payout = win ? Math.floor(amount * target) : 0;
    const betId = recordBet(db, userId, 'crash', amount, payout, roll, { crashPoint: point, cashout: target });
    return { betId, crashPoint: point, cashout: target, win, payout, nonce: roll.nonce };
  });
}

module.exports = { play, crashPoint };
