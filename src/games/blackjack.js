const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const { tx } = require('../db');
const { AppError } = require('../errors');
const fair = require('../fair');
const { parseAmount, placeBet, recordBet, card } = require('./common');

function score(hand) {
  let t = 0, aces = 0;
  for (const c of hand) {
    if (c.rank === 'A') { aces++; t += 11; } else if (['J', 'Q', 'K'].includes(c.rank)) t += 10; else t += Number(c.rank);
  }
  while (t > 21 && aces) { t -= 10; aces--; }
  return { total: t, soft: aces > 0 };
}
const isBlackjack = (h) => h.length === 2 && score(h).total === 21;

// Cards are drawn in order from the bet's provably fair float stream; state.drawn tracks position.
function drawer(seed, nonce, state) {
  const all = fair.take(seed.server_seed, seed.client_seed, nonce, state.drawn + 1);
  state.drawn++;
  return card(all[all.length - 1]);
}

function view(bet, state, reveal) {
  return {
    betId: bet.id, amount: state.amount, status: bet.status,
    player: state.player, playerTotal: score(state.player).total,
    dealer: reveal ? state.dealer : [state.dealer[0], { hidden: true }],
    dealerTotal: reveal ? score(state.dealer).total : score([state.dealer[0]]).total,
    outcome: state.outcome || null, payout: bet.payout, canDouble: !state.outcome && state.player.length === 2,
  };
}

function settle(db, userId, bet, state) {
  // Dealer plays out unless the player busted.
  const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
  const p = score(state.player).total;
  if (p <= 21) {
    for (;;) {
      const d = score(state.dealer);
      if (d.total < 17 || (d.total === 17 && d.soft && config.blackjack.dealerHitsSoft17)) state.dealer.push(drawer(seed, bet.nonce, state));
      else break;
    }
  }
  const d = score(state.dealer).total;
  let payout = 0;
  if (p > 21) state.outcome = 'bust';
  else if (d > 21 || p > d) { state.outcome = 'win'; payout = state.amount * 2; }
  else if (p === d) { state.outcome = 'push'; payout = state.amount; }
  else state.outcome = 'lose';
  db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), bet.id);
  if (payout > 0) ledger.post(db, userId, 'win', payout, `blackjack:${bet.id}`);
  return { ...bet, status: 'settled', payout };
}

function start(db, userId, body) {
  const amount = parseAmount(body.amount);
  return tx(db, () => {
    if (db.prepare("SELECT 1 FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId)) throw new AppError('Finish your current hand first');
    const roll = placeBet(db, userId, 'blackjack', amount);
    const f = roll.floats(4);
    const state = { amount, player: [card(f[0]), card(f[2])], dealer: [card(f[1]), card(f[3])], drawn: 4 };
    const betId = recordBet(db, userId, 'blackjack', amount, 0, roll, state, 'active');
    let bet = db.prepare('SELECT * FROM bets WHERE id = ?').get(betId);
    const pBJ = isBlackjack(state.player), dBJ = isBlackjack(state.dealer);
    if (pBJ || dBJ) {
      const payout = pBJ && dBJ ? amount : pBJ ? Math.floor(amount * config.blackjack.blackjackPays) : 0;
      state.outcome = pBJ && dBJ ? 'push' : pBJ ? 'blackjack' : 'dealer_blackjack';
      db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), betId);
      if (payout) ledger.post(db, userId, 'win', payout, `blackjack:${betId}`);
      bet = { ...bet, status: 'settled', payout };
      return view(bet, state, true);
    }
    return view(bet, state, false);
  });
}

function action(db, userId, body) {
  const act = body.action;
  if (!['hit', 'stand', 'double'].includes(act)) throw new AppError('Action must be hit, stand or double');
  return tx(db, () => {
    let bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId);
    if (!bet) throw new AppError('No active hand', 404);
    const state = JSON.parse(bet.result);
    const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
    if (act === 'double') {
      if (state.player.length !== 2) throw new AppError('You can only double on your first two cards');
      bonus.checkBet(db, userId, state.amount * 2);
      ledger.post(db, userId, 'bet', -state.amount, `blackjack:${bet.id}:double`);
      bonus.onWager(db, userId, state.amount, 'blackjack');
      db.prepare('UPDATE bets SET amount = amount + ? WHERE id = ?').run(state.amount, bet.id);
      state.amount *= 2;
      state.player.push(drawer(seed, bet.nonce, state));
      bet = settle(db, userId, bet, state);
      return view(bet, state, true);
    }
    if (act === 'hit') {
      state.player.push(drawer(seed, bet.nonce, state));
      if (score(state.player).total >= 21) { bet = settle(db, userId, bet, state); return view(bet, state, true); }
      db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), bet.id);
      return view(bet, state, false);
    }
    bet = settle(db, userId, bet, state);
    return view(bet, state, true);
  });
}

function active(db, userId) {
  const bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId);
  return bet ? view(bet, JSON.parse(bet.result), false) : null;
}

module.exports = { start, action, active, score };
