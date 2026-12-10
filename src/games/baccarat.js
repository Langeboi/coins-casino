const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet, card } = require('./common');

const value = (c) => (c.rank === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(c.rank) ? 0 : Number(c.rank));
const total = (hand) => hand.reduce((s, c) => s + value(c), 0) % 10;

// Standard punto banco drawing rules. floats: at least 6.
function deal(floats) {
  let i = 0;
  const next = () => card(floats[i++]);
  const player = [next(), next()];
  const banker = [next(), next()];
  let p = total(player), b = total(banker);
  if (p < 8 && b < 8) {
    let playerThird = null;
    if (p <= 5) { playerThird = next(); player.push(playerThird); }
    let bankerDraws;
    if (!playerThird) bankerDraws = b <= 5;
    else {
      const t = value(playerThird);
      bankerDraws = b <= 2 || (b === 3 && t !== 8) || (b === 4 && t >= 2 && t <= 7) || (b === 5 && t >= 4 && t <= 7) || (b === 6 && (t === 6 || t === 7));
    }
    if (bankerDraws) banker.push(next());
    p = total(player); b = total(banker);
  }
  const winner = p > b ? 'player' : b > p ? 'banker' : 'tie';
  return { player, banker, playerTotal: p, bankerTotal: b, winner };
}

function play(db, userId, body) {
  const side = body.side;
  if (!['player', 'banker', 'tie'].includes(side)) throw new AppError('Bet on player, banker or tie');
  const amount = parseAmount(body.amount);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'baccarat', amount);
    const r = deal(roll.floats(6));
    let payout = 0;
    if (r.winner === side) payout = Math.floor(amount * config.baccarat.payout[side]);
    else if (r.winner === 'tie') payout = amount; // player/banker bets push on a tie
    const betId = recordBet(db, userId, 'baccarat', amount, payout, roll, { ...r, bet: side });
    return { betId, ...r, bet: side, payout, win: payout > amount, nonce: roll.nonce };
  });
}

module.exports = { play, deal, total };
