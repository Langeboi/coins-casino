const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
const { tx } = require('../db');
const { AppError } = require('../errors');
const fair = require('../fair');
const { parseAmount, placeBet, recordBet, card } = require('./common');

// Side bet pay tables, "X to 1" (a win returns the stake plus X times the stake).
// Cards come from an infinite deck, where the usual live-dealer tables (Mixed Pair 6:1, Three of a Kind 30:1)
// would give the player an edge, so these are tuned to ~6%: Perfect Pairs 5.8%, 21+3 6.4%.
const SIDE_BETS = {
  perfectPairs: { perfect: 25, coloured: 12, mixed: 4 },
  twentyOnePlus3: { suitedTrips: 100, straightFlush: 40, threeOfAKind: 20, straight: 10, flush: 5 },
};
const SIDE_LABELS = {
  perfect: 'Perfect Pair', coloured: 'Coloured Pair', mixed: 'Mixed Pair',
  suitedTrips: 'Suited Trips', straightFlush: 'Straight Flush', threeOfAKind: 'Three of a Kind', straight: 'Straight', flush: 'Flush',
};

const RANK_ORDER = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const RED = new Set(['♥', '♦']);
const value = (c) => (c.rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank));

function score(hand) {
  let t = 0, aces = 0;
  for (const c of hand) {
    if (c.rank === 'A') { aces++; t += 11; } else if (['J', 'Q', 'K'].includes(c.rank)) t += 10; else t += Number(c.rank);
  }
  while (t > 21 && aces) { t -= 10; aces--; }
  return { total: t, soft: aces > 0 };
}
const isBlackjack = (h) => h.length === 2 && score(h).total === 21;

// Perfect Pairs: the player's first two cards.
function perfectPairs([a, b]) {
  if (a.rank !== b.rank) return null;
  if (a.suit === b.suit) return 'perfect';
  if (RED.has(a.suit) === RED.has(b.suit)) return 'coloured';
  return 'mixed';
}

// 21+3: the player's first two cards plus the dealer's up card, scored as a three card poker hand.
function twentyOnePlus3(cards) {
  const flush = cards.every((c) => c.suit === cards[0].suit);
  const trips = cards.every((c) => c.rank === cards[0].rank);
  const idx = cards.map((c) => RANK_ORDER.indexOf(c.rank)).sort((x, y) => x - y);
  const consecutive = (v) => v[1] === v[0] + 1 && v[2] === v[1] + 1;
  // Ace plays low (A-2-3) or high (Q-K-A).
  const straight = consecutive(idx) || (idx[0] === 0 && idx[1] === 11 && idx[2] === 12);
  if (trips && flush) return 'suitedTrips';
  if (straight && flush) return 'straightFlush';
  if (trips) return 'threeOfAKind';
  if (straight) return 'straight';
  if (flush) return 'flush';
  return null;
}

// Cards are drawn in order from the bet's provably fair float stream; state.drawn tracks position.
function drawer(seed, nonce, state) {
  const all = fair.take(seed.server_seed, seed.client_seed, nonce, state.drawn + 1);
  state.drawn++;
  return card(all[all.length - 1]);
}

// Hands started before splits existed stored a single `player` array.
function normalize(state) {
  if (!state.hands) {
    state.hands = [{ cards: state.player, bet: state.amount, done: false }];
    state.active = 0;
    state.side = {};
    delete state.player;
  }
  return state;
}

const insurancePending = (state) => !!state.insurance?.pending;
const insuranceCost = (state) => Math.floor(state.hands[0].bet / 2);

const canSplit = (state) => {
  const h = state.hands[state.active];
  return state.hands.length === 1 && h.cards.length === 2 && value(h.cards[0]) === value(h.cards[1]);
};
const canDouble = (state) => {
  const h = state.hands[state.active];
  return h.cards.length === 2 && !h.splitAces;
};

function view(bet, state, reveal) {
  const settled = bet.status === 'settled';
  const hands = state.hands.map((h) => {
    const s = score(h.cards);
    return { cards: h.cards, total: s.total, soft: s.soft && s.total < 21, bet: h.bet, doubled: !!h.doubled, outcome: h.outcome || null, payout: h.payout ?? null };
  });
  const cur = hands[Math.min(state.active, hands.length - 1)];
  return {
    betId: bet.id, status: bet.status, amount: bet.amount, payout: bet.payout,
    hands, activeHand: settled ? null : state.active,
    // Single-hand fields kept for older clients.
    player: cur.cards, playerTotal: cur.total,
    dealer: reveal ? state.dealer : [state.dealer[0], { hidden: true }],
    dealerTotal: reveal ? score(state.dealer).total : score([state.dealer[0]]).total,
    side: state.side,
    outcome: state.outcome || null,
    // Dealer shows an ace: the player must take or decline insurance (half the main bet, pays 2:1) before playing.
    insuranceOffered: !settled && insurancePending(state),
    insuranceCost: insurancePending(state) ? insuranceCost(state) : null,
    insurance: state.insurance && !state.insurance.pending ? state.insurance : null,
    canDouble: !settled && !insurancePending(state) && canDouble(state),
    canSplit: !settled && !insurancePending(state) && canSplit(state),
  };
}

function settle(db, userId, bet, state) {
  const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
  // Dealer plays out unless every player hand busted.
  if (state.hands.some((h) => score(h.cards).total <= 21)) {
    for (;;) {
      const d = score(state.dealer);
      if (d.total < 17 || (d.total === 17 && d.soft && config.blackjack.dealerHitsSoft17)) state.dealer.push(drawer(seed, bet.nonce, state));
      else break;
    }
  }
  const d = score(state.dealer).total;
  let main = 0;
  for (const h of state.hands) {
    const p = score(h.cards).total;
    if (p > 21) { h.outcome = 'bust'; h.payout = 0; }
    else if (d > 21 || p > d) { h.outcome = 'win'; h.payout = Math.floor(h.bet * config.blackjack.winPays); }
    else if (p === d) { h.outcome = 'push'; h.payout = h.bet; }
    else { h.outcome = 'lose'; h.payout = 0; }
    main += h.payout;
  }
  state.active = state.hands.length - 1;
  const outcomes = state.hands.map((h) => h.outcome);
  state.outcome = outcomes.length === 1 ? outcomes[0] : outcomes.includes('win') ? 'win' : outcomes.every((o) => o === 'push') ? 'push' : 'lose';
  const payout = main + (state.sidePayout || 0) + (state.insurance?.payout || 0);
  db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), bet.id);
  if (main > 0) ledger.post(db, userId, 'win', main, `blackjack:${bet.id}`);
  return { ...bet, status: 'settled', payout };
}

// The dealer peeks for blackjack (and the player's own blackjack pays) before anyone acts.
// Returns the settled bet, or null when play goes on.
function settleNaturals(db, userId, bet, state) {
  const h = state.hands[0];
  const pBJ = isBlackjack(h.cards), dBJ = isBlackjack(state.dealer);
  if (!pBJ && !dBJ) return null;
  const main = pBJ && dBJ ? h.bet : pBJ ? Math.floor(h.bet * config.blackjack.blackjackPays) : 0;
  h.done = true;
  h.outcome = pBJ && dBJ ? 'push' : pBJ ? 'blackjack' : 'dealer_blackjack';
  h.payout = main;
  state.outcome = h.outcome;
  const payout = main + (state.sidePayout || 0) + (state.insurance?.payout || 0);
  db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), bet.id);
  if (main) ledger.post(db, userId, 'win', main, `blackjack:${bet.id}`);
  return { ...bet, status: 'settled', payout };
}

// Moves to the next unfinished hand, dealing the second card to a freshly split hand. Returns true when all hands are done.
function advance(seed, bet, state) {
  for (;;) {
    const h = state.hands[state.active];
    if (!h.done) {
      if (h.cards.length === 1) {
        h.cards.push(drawer(seed, bet.nonce, state));
        if (h.splitAces || score(h.cards).total === 21) h.done = true;
        continue;
      }
      return false;
    }
    if (state.active === state.hands.length - 1) return true;
    state.active++;
  }
}

function sideAmount(v) {
  if (v === undefined || v === null || v === '' || Number(v) === 0) return 0;
  return parseAmount(v);
}

function start(db, userId, body) {
  const amount = parseAmount(body.amount);
  const pp = sideAmount(body.perfectPairs);
  const t3 = sideAmount(body.twentyOnePlus3);
  return tx(db, () => {
    if (db.prepare("SELECT 1 FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId)) throw new AppError('Finish your current hand first');
    const total = amount + pp + t3;
    const roll = placeBet(db, userId, 'blackjack', total);
    // Deal order: player, dealer, player, dealer (hole card).
    const f = roll.floats(4);
    const player = [card(f[0]), card(f[2])];
    const dealer = [card(f[1]), card(f[3])];
    const state = { hands: [{ cards: player, bet: amount, done: false }], active: 0, dealer, drawn: 4, side: {}, sidePayout: 0 };
    if (pp) {
      const r = perfectPairs(player);
      const pay = r ? pp * (SIDE_BETS.perfectPairs[r] + 1) : 0;
      state.side.perfectPairs = { bet: pp, result: r, label: r ? SIDE_LABELS[r] : null, odds: r ? SIDE_BETS.perfectPairs[r] : null, payout: pay };
      state.sidePayout += pay;
    }
    if (t3) {
      const r = twentyOnePlus3([...player, dealer[0]]);
      const pay = r ? t3 * (SIDE_BETS.twentyOnePlus3[r] + 1) : 0;
      state.side.twentyOnePlus3 = { bet: t3, result: r, label: r ? SIDE_LABELS[r] : null, odds: r ? SIDE_BETS.twentyOnePlus3[r] : null, payout: pay };
      state.sidePayout += pay;
    }
    const betId = recordBet(db, userId, 'blackjack', total, 0, roll, state, 'active');
    // Side bets settle on the deal, so they pay straight away.
    if (state.sidePayout) {
      ledger.post(db, userId, 'win', state.sidePayout, `blackjack:${betId}:side`);
      db.prepare('UPDATE bets SET payout = ? WHERE id = ?').run(state.sidePayout, betId);
    }
    const bet = db.prepare('SELECT * FROM bets WHERE id = ?').get(betId);
    // Ace up: offer insurance first (also covers "even money" on a player blackjack). Needs a stake of at least 0.02.
    if (dealer[0].rank === 'A' && insuranceCost(state) > 0) {
      state.insurance = { pending: true };
      db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), betId);
      return view(bet, state, false);
    }
    const done = settleNaturals(db, userId, bet, state);
    if (done) return view(done, state, true);
    db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), betId);
    return view(bet, state, false);
  });
}

function charge(db, userId, bet, amount, ref) {
  bonus.checkBet(db, userId, bet.amount + amount); // max bet while a bonus is active covers the whole hand
  ledger.post(db, userId, 'bet', -amount, `blackjack:${bet.id}:${ref}`);
  bonus.onWager(db, userId, amount, 'blackjack');
  vip.onWager(db, userId, amount, 'blackjack');
  turnover.onWager(db, userId, amount);
  db.prepare('UPDATE bets SET amount = amount + ? WHERE id = ?').run(amount, bet.id);
  return { ...bet, amount: bet.amount + amount };
}

function action(db, userId, body) {
  const act = body.action;
  if (!['hit', 'stand', 'double', 'split', 'insurance', 'noinsurance'].includes(act)) throw new AppError('Action must be hit, stand, double, split, insurance or noinsurance');
  return tx(db, () => {
    let bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId);
    if (!bet) throw new AppError('No active hand', 404);
    const state = normalize(JSON.parse(bet.result));
    const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
    const hand = state.hands[state.active];

    if (insurancePending(state) !== (act === 'insurance' || act === 'noinsurance')) {
      throw new AppError(insurancePending(state) ? 'Take or decline insurance first' : 'Insurance is only offered when the dealer shows an ace');
    }
    if (act === 'insurance' || act === 'noinsurance') {
      if (act === 'insurance') {
        const cost = insuranceCost(state);
        bet = charge(db, userId, bet, cost, 'insurance');
        const won = isBlackjack(state.dealer);
        state.insurance = { bet: cost, won, payout: won ? cost * 3 : 0 }; // 2:1, stake back
        if (won) ledger.post(db, userId, 'win', cost * 3, `blackjack:${bet.id}:insurance`);
      } else {
        state.insurance = { bet: 0, won: false, payout: 0, declined: true };
      }
      const done = settleNaturals(db, userId, bet, state);
      if (done) return view(done, state, true);
      db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), bet.id);
      return view(bet, state, false);
    }

    if (act === 'split') {
      if (!canSplit(state)) throw new AppError('You can only split a pair on your first two cards');
      bet = charge(db, userId, bet, hand.bet, 'split');
      const aces = hand.cards[0].rank === 'A';
      state.hands = [
        { cards: [hand.cards[0]], bet: hand.bet, done: false, split: true, splitAces: aces },
        { cards: [hand.cards[1]], bet: hand.bet, done: false, split: true, splitAces: aces },
      ];
      state.active = 0;
    } else if (act === 'double') {
      if (!canDouble(state)) throw new AppError('You can only double on your first two cards');
      bet = charge(db, userId, bet, hand.bet, 'double');
      hand.bet *= 2;
      hand.doubled = true;
      hand.cards.push(drawer(seed, bet.nonce, state));
      hand.done = true;
    } else if (act === 'hit') {
      hand.cards.push(drawer(seed, bet.nonce, state));
      if (score(hand.cards).total >= 21) hand.done = true;
    } else {
      hand.done = true;
    }

    if (advance(seed, bet, state)) {
      bet = settle(db, userId, bet, state);
      return view(bet, state, true);
    }
    db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), bet.id);
    return view(bet, state, false);
  });
}

function active(db, userId) {
  const bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'blackjack' AND status = 'active'").get(userId);
  return bet ? view(bet, normalize(JSON.parse(bet.result)), false) : null;
}

const rules = () => ({ ...config.blackjack, insurancePays: 2, sideBets: SIDE_BETS, sideLabels: SIDE_LABELS });

module.exports = { start, action, active, rules, score, perfectPairs, twentyOnePlus3, SIDE_BETS };
