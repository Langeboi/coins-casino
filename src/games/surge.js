// Surge Blackjack: blackjack with a Surge fee on each round that buys random multipliers.
//
// Round flow (all of it from the bet's provably fair float stream, see surgeFromFloats):
//   1. Floats 0-11 decide the round's surge (which final totals carry a multiplier, and how big) and whether one
//      of the player's first two cards is golden. They are shown before any card is dealt.
//   2. Cards come from float 16 on: player, dealer, player, dealer (hole card), then every hit / double / split /
//      dealer draw takes the next float. Same infinite deck and rules as plain blackjack, minus insurance and side bets.
//   3. A hand that wins on a surged total (17-21, or Blackjack for a natural) charges that multiplier into the player's
//      NEXT Surge round (the highest one if two hands win). That round is a rebet of the same stake (no other bet size
//      is accepted), and every winning hand there pays multiplier to 1. A golden card makes its hand pay golden.pays to 1 when it wins.
// The house edge with optimal play, the carried multiplier included, is in scripts/house-edge.js (surgeEdge).
const config = require('../config');
const ledger = require('../ledger');
const bonus = require('../bonus');
const vip = require('../vip');
const turnover = require('../turnover');
const { tx } = require('../db');
const { AppError } = require('../errors');
const fair = require('../fair');
const { parseAmount, placeBet, recordBet, card } = require('./common');
const { score } = require('./blackjack');

const GAME = 'surge';
const SLOTS = ['17', '18', '19', '20', '21', 'BJ'];
const CARD_OFFSET = 16; // floats 0-15 are reserved for the surge, cards start at 16
const cfg = () => config.surge;

const value = (c) => (c.rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank));
const isBlackjack = (h) => h.length === 2 && score(h).total === 21;

// Picks a key from a { key: weight } table with one float.
function weighted(table, f) {
  const entries = Object.entries(table);
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = f * total;
  for (const [k, w] of entries) { if (x < w) return k; x -= w; }
  return entries[entries.length - 1][0];
}

// floats[0]: how many totals surge. floats[1..5]: Fisher-Yates shuffle of the six totals (the first `count` surge).
// floats[6..9]: each surged total's multiplier, in shuffle order. floats[10] < golden.chance: a golden card,
// floats[11] < 0.5: it is your first card, else your second.
function surgeFromFloats(f, c = cfg()) {
  const count = Number(weighted(c.counts, f[0]));
  const order = [...SLOTS];
  for (let i = order.length - 1, k = 1; i > 0; i--, k++) {
    const j = Math.floor(f[k] * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const surge = {};
  for (let i = 0; i < count; i++) surge[order[i]] = Number(weighted(c.values, f[6 + i]));
  const golden = f[10] < c.golden.chance ? (f[11] < 0.5 ? 0 : 1) : null;
  return { surge, golden };
}

function drawer(seed, nonce, state) {
  const all = fair.take(seed.server_seed, seed.client_seed, nonce, CARD_OFFSET + state.drawn + 1);
  state.drawn++;
  return card(all[all.length - 1]);
}

const slotOf = (h, natural) => (natural ? 'BJ' : String(score(h.cards).total));
const canSplit = (state) => {
  const h = state.hands[state.active];
  return state.hands.length === 1 && h.cards.length === 2 && value(h.cards[0]) === value(h.cards[1]);
};
const canDouble = (state) => {
  const h = state.hands[state.active];
  return h.cards.length === 2 && !h.splitAces;
};

// The player's charge waiting for their next round: the newest settled Surge round's carryOut.
function pendingCharge(db, userId) {
  const last = db.prepare("SELECT result FROM bets WHERE user_id = ? AND game = ? AND status = 'settled' ORDER BY id DESC LIMIT 1").get(userId, GAME);
  if (!last) return null;
  try { return JSON.parse(last.result).carryOut || null; } catch { return null; }
}

function view(bet, state, reveal) {
  const settled = bet.status === 'settled';
  const hands = state.hands.map((h) => {
    const s = score(h.cards);
    return {
      cards: h.cards, total: s.total, soft: s.soft && s.total < 21, bet: h.bet, doubled: !!h.doubled,
      golden: h.golden ?? null, outcome: h.outcome || null, payout: h.payout ?? null, multiplier: h.multiplier ?? null, earned: h.earned ?? null,
    };
  });
  return {
    betId: bet.id, status: bet.status, amount: bet.amount, payout: bet.payout,
    stake: state.stake, fee: state.fee,
    surge: state.surge, carryIn: state.carryIn || null, carryOut: settled ? state.carryOut || null : null,
    hands, activeHand: settled ? null : state.active,
    dealer: reveal ? state.dealer : [state.dealer[0], { hidden: true }],
    dealerTotal: reveal ? score(state.dealer).total : score([state.dealer[0]]).total,
    outcome: state.outcome || null,
    canDouble: !settled && canDouble(state),
    canSplit: !settled && canSplit(state),
  };
}

// Pays one hand. base = the hand's stake before doubling (the round's main stake). Of that, the part covered by
// the carried charge pays the charge's multiplier, the rest pays 1:1 (3:2 for a natural), a golden card lifts
// both to at least golden.pays, and a double's extra stake always pays 1:1.
function handPayout(state, h, natural) {
  const base = state.stake;
  const normal = natural ? 1.5 : 1;
  const gold = h.golden != null ? cfg().golden.pays : 0;
  const carry = state.carryIn;
  const covered = carry ? Math.min(base, carry.cap) : 0;
  const boosted = Math.max(normal, gold, carry ? carry.mult : 0);
  const rest = Math.max(normal, gold);
  const profit = covered * boosted + (base - covered) * rest + (h.doubled ? base : 0);
  h.multiplier = boosted > normal || rest > normal ? Math.max(boosted, rest) : null;
  return h.bet + Math.floor(profit);
}

function finish(db, userId, bet, state) {
  let main = 0;
  let earned = null;
  for (const h of state.hands) {
    main += h.payout;
    if (['win', 'blackjack'].includes(h.outcome)) {
      const m = state.surge[slotOf(h, h.outcome === 'blackjack')];
      if (m) { h.earned = m; earned = Math.max(earned || 0, m); }
    }
  }
  state.carryOut = earned ? { mult: earned, cap: state.stake } : null;
  const payout = main;
  db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), bet.id);
  if (main > 0) ledger.post(db, userId, 'win', main, `${GAME}:${bet.id}`);
  return { ...bet, status: 'settled', payout };
}

function settle(db, userId, bet, state) {
  const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
  if (state.hands.some((h) => score(h.cards).total <= 21)) {
    for (;;) {
      const d = score(state.dealer);
      if (d.total < 17 || (d.total === 17 && d.soft && cfg().dealerHitsSoft17)) state.dealer.push(drawer(seed, bet.nonce, state));
      else break;
    }
  }
  const d = score(state.dealer).total;
  for (const h of state.hands) {
    const p = score(h.cards).total;
    if (p > 21) { h.outcome = 'bust'; h.payout = 0; }
    else if (d > 21 || p > d) { h.outcome = 'win'; h.payout = handPayout(state, h, false); }
    else if (p === d) { h.outcome = 'push'; h.payout = h.bet; }
    else { h.outcome = 'lose'; h.payout = 0; }
  }
  state.active = state.hands.length - 1;
  const outcomes = state.hands.map((h) => h.outcome);
  state.outcome = outcomes.length === 1 ? outcomes[0] : outcomes.includes('win') ? 'win' : outcomes.every((o) => o === 'push') ? 'push' : 'lose';
  return finish(db, userId, bet, state);
}

// Dealer peeks for blackjack; a player natural pays straight away. Returns the settled bet or null.
function settleNaturals(db, userId, bet, state) {
  const h = state.hands[0];
  const pBJ = isBlackjack(h.cards), dBJ = isBlackjack(state.dealer);
  if (!pBJ && !dBJ) return null;
  h.done = true;
  if (pBJ && dBJ) { h.outcome = 'push'; h.payout = h.bet; }
  else if (pBJ) { h.outcome = 'blackjack'; h.payout = handPayout(state, h, true); }
  else { h.outcome = 'dealer_blackjack'; h.payout = 0; }
  state.outcome = h.outcome;
  return finish(db, userId, bet, state);
}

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

const feeFor = (amount) => Math.max(1, Math.round(amount * cfg().fee));

function start(db, userId, body) {
  const amount = parseAmount(body.amount);
  return tx(db, () => {
    if (db.prepare("SELECT 1 FROM bets WHERE user_id = ? AND game = ? AND status = 'active'").get(userId, GAME)) throw new AppError('Finish your current hand first');
    const fee = feeFor(amount);
    const carryIn = pendingCharge(db, userId);
    // A charged hand is a rebet: same stake as the hand that won the charge (doubles and splits stay allowed).
    if (carryIn && amount !== carryIn.cap) throw new AppError(`Your ${carryIn.mult}x charge locks this hand to a rebet of ${(carryIn.cap / 100).toFixed(2)} Coins`);
    const roll = placeBet(db, userId, GAME, amount + fee);
    const f = roll.floats(CARD_OFFSET + 4);
    const { surge, golden } = surgeFromFloats(f);
    const player = [card(f[CARD_OFFSET]), card(f[CARD_OFFSET + 2])];
    const dealer = [card(f[CARD_OFFSET + 1]), card(f[CARD_OFFSET + 3])];
    if (golden != null) player[golden].golden = true;
    const state = {
      stake: amount, fee, surge, golden, carryIn,
      hands: [{ cards: player, bet: amount, done: false, golden: golden != null ? golden : null }],
      active: 0, dealer, drawn: 4,
    };
    const betId = recordBet(db, userId, GAME, amount + fee, 0, roll, state, 'active');
    const bet = db.prepare('SELECT * FROM bets WHERE id = ?').get(betId);
    const done = settleNaturals(db, userId, bet, state);
    if (done) return view(done, state, true);
    db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), betId);
    return view(bet, state, false);
  });
}

function charge(db, userId, bet, amount, ref) {
  bonus.checkBet(db, userId, bet.amount + amount);
  ledger.post(db, userId, 'bet', -amount, `${GAME}:${bet.id}:${ref}`);
  bonus.onWager(db, userId, amount, GAME);
  vip.onWager(db, userId, amount, GAME);
  turnover.onWager(db, userId, amount);
  db.prepare('UPDATE bets SET amount = amount + ? WHERE id = ?').run(amount, bet.id);
  return { ...bet, amount: bet.amount + amount };
}

function action(db, userId, body) {
  const act = body.action;
  if (!['hit', 'stand', 'double', 'split'].includes(act)) throw new AppError('Action must be hit, stand, double or split');
  return tx(db, () => {
    let bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = ? AND status = 'active'").get(userId, GAME);
    if (!bet) throw new AppError('No active hand', 404);
    const state = JSON.parse(bet.result);
    const seed = db.prepare('SELECT * FROM seeds WHERE id = ?').get(bet.seed_id);
    const hand = state.hands[state.active];

    if (act === 'split') {
      if (!canSplit(state)) throw new AppError('You can only split a pair on your first two cards');
      bet = charge(db, userId, bet, hand.bet, 'split');
      const aces = hand.cards[0].rank === 'A';
      // A golden card stays with its own hand.
      state.hands = [0, 1].map((i) => ({ cards: [hand.cards[i]], bet: hand.bet, done: false, split: true, splitAces: aces, golden: hand.cards[i].golden ? 0 : null }));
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

// The open round (if any) and the charge waiting for the next one.
function active(db, userId) {
  const bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = ? AND status = 'active'").get(userId, GAME);
  return { hand: bet ? view(bet, JSON.parse(bet.result), false) : null, charge: bet ? null : pendingCharge(db, userId) };
}

const rules = () => ({ ...cfg(), slots: SLOTS, blackjackPays: 2.5, cardOffset: CARD_OFFSET });

module.exports = { start, action, active, rules, surgeFromFloats, handPayout, SLOTS, CARD_OFFSET };
