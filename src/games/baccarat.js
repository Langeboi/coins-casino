const config = require('../config');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet, card } = require('./common');

const value = (c) => (c.rank === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(c.rank) ? 0 : Number(c.rank));
const total = (hand) => hand.reduce((s, c) => s + value(c), 0) % 10;

const MAIN_BETS = ['player', 'banker', 'tie'];
const SIDE_BETS = ['playerPair', 'bankerPair', 'eitherPair', 'perfectPair', 'playerBonus', 'bankerBonus'];
const BET_KINDS = [...MAIN_BETS, ...SIDE_BETS];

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

const isPair = (h) => h[0].rank === h[1].rank;
const isPerfect = (h) => isPair(h) && h[0].suit === h[1].suit;
const isNatural = (h) => h.length === 2 && total(h) >= 8;

// Total return per 1 staked for each bet kind (0 = lost, 1 = push).
function multipliers(r) {
  const pay = config.baccarat.payout;
  const sb = config.baccarat.sideBets;
  const pPair = isPair(r.player), bPair = isPair(r.banker);
  const perfect = Number(isPerfect(r.player)) + Number(isPerfect(r.banker));
  const bonus = (side) => {
    const other = side === 'player' ? 'banker' : 'player';
    const mine = r[`${side}Total`], theirs = r[`${other}Total`];
    if (r.winner === 'tie') return isNatural(r[side]) ? sb.bonus.naturalTie : 0;
    if (r.winner !== side) return 0;
    if (isNatural(r[side])) return sb.bonus.natural;
    return sb.bonus.margin[side][mine - theirs] || 0;
  };
  return {
    player: r.winner === 'player' ? pay.player : r.winner === 'tie' ? 1 : 0,
    banker: r.winner === 'banker' ? pay.banker : r.winner === 'tie' ? 1 : 0,
    tie: r.winner === 'tie' ? pay.tie : 0,
    playerPair: pPair ? sb.playerPair : 0,
    bankerPair: bPair ? sb.bankerPair : 0,
    eitherPair: pPair || bPair ? sb.eitherPair : 0,
    perfectPair: perfect === 2 ? sb.perfectPair.both : perfect === 1 ? sb.perfectPair.one : 0,
    playerBonus: bonus('player'),
    bankerBonus: bonus('banker'),
  };
}

// Accepts { bets: { player: 1, playerPair: 0.5, ... } } or the old { side, amount }.
function parseBets(body) {
  const raw = body.bets && typeof body.bets === 'object' ? body.bets : body.side !== undefined ? { [body.side]: body.amount } : null;
  if (!raw) throw new AppError('Place at least one bet');
  const bets = {};
  for (const [kind, v] of Object.entries(raw)) {
    if (!BET_KINDS.includes(kind)) throw new AppError(`Unknown bet: ${kind}`);
    if (v === undefined || v === null || v === '' || Number(v) === 0) continue;
    bets[kind] = parseAmount(v);
  }
  if (!Object.keys(bets).length) throw new AppError('Place at least one bet');
  if (bets.player && bets.banker) throw new AppError('Bet on Player or Banker, not both');
  const stake = Object.values(bets).reduce((s, a) => s + a, 0);
  if (stake > config.MAX_BET) throw new AppError(`Maximum total bet is ${config.MAX_BET / 100} Coins`);
  return { bets, stake };
}

function settle(r, bets) {
  const m = multipliers(r);
  const results = {};
  let payout = 0;
  for (const [kind, amount] of Object.entries(bets)) {
    const p = Math.floor(amount * m[kind]);
    results[kind] = { amount, payout: p, multiplier: m[kind] };
    payout += p;
  }
  return { results, payout };
}

function play(db, userId, body) {
  const { bets, stake } = parseBets(body);
  return tx(db, () => {
    const roll = placeBet(db, userId, 'baccarat', stake);
    const r = deal(roll.floats(6));
    const { results, payout } = settle(r, bets);
    const bet = MAIN_BETS.find((k) => bets[k]) || null;
    const betId = recordBet(db, userId, 'baccarat', stake, payout, roll, { ...r, bets });
    return { betId, ...r, bet, bets: results, stake, payout, win: payout > stake, nonce: roll.nonce };
  });
}

module.exports = { play, deal, total, multipliers, settle, parseBets, BET_KINDS };
