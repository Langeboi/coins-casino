const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
const fair = require('../fair');
const limits = require('../limits');
const { AppError } = require('../errors');

function parseAmount(v) {
  if (typeof v === 'string') v = v.trim();
  if (!((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && /^\d{1,8}(\.\d{1,2})?$/.test(v)))) {
    throw new AppError('Enter a bet amount, e.g. 1.50');
  }
  const n = Math.round(Number(v) * 100);
  if (!Number.isFinite(n) || n < config.MIN_BET) throw new AppError(`Minimum bet is ${config.MIN_BET / 100} Coins`);
  if (n > config.MAX_AMOUNT) throw new AppError('That amount is too large');
  return n;
}

// Inside a transaction: takes the stake, counts wagering, reserves a provably fair roll.
function placeBet(db, userId, game, amount) {
  limits.assertNotExcluded(db, userId, 'place bets');
  bonus.checkBet(db, userId, amount);
  ledger.post(db, userId, 'bet', -amount, game);
  bonus.onWager(db, userId, amount, game);
  vip.onWager(db, userId, amount, game);
  turnover.onWager(db, userId, amount);
  return fair.nextRoll(db, userId);
}

function recordBet(db, userId, game, amount, payout, roll, result, status = 'settled') {
  const r = db.prepare('INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(userId, game, amount, payout, roll.seedId, roll.nonce, JSON.stringify(result), status);
  const betId = Number(r.lastInsertRowid);
  if (status === 'settled' && payout > 0) ledger.post(db, userId, 'win', payout, `${game}:${betId}`);
  return betId;
}

// Cards from an "infinite deck": each float picks one of 52 cards.
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const SUITS = ['♠', '♥', '♦', '♣'];
function card(f) {
  const i = Math.floor(f * 52);
  return { rank: RANKS[i % 13], suit: SUITS[Math.floor(i / 13)] };
}

module.exports = { parseAmount, placeBet, recordBet, card };
