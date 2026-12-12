// Shared engine for "pick until you cash out" games (Mines, Towers).
// The hidden layout is fixed from the bet's provably fair floats when the round starts, so every pick and the
// final layout can be recomputed from the revealed server seed. Rounds are stored in `bets` with status 'active'
// (like blackjack): one open round per game per player, and seeds can't be rotated while one is open.
//
// A game definition supplies:
//   setup(body)            -> validated options, e.g. { mines: 3 }
//   floatCount(setup)      -> floats needed for the layout
//   layout(setup, floats)  -> hidden layout (never sent to the player before the round ends)
//   maxSteps(setup)        -> safe picks that finish the round
//   parsePick(state, pick) -> validated pick for the next step (throws AppError)
//   isSafe(state, pick)    -> whether that pick survives (state.picks holds the earlier picks)
//   survival(setup, k)     -> chance of k safe picks in a row
//   houseEdge, maxMultiplier
const ledger = require('../ledger');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount, placeBet, recordBet } = require('./common');

// Draws k distinct values from 0..n-1 without replacement, one float per draw.
function drawDistinct(floats, n, k) {
  const pool = Array.from({ length: n }, (_, i) => i);
  const out = [];
  for (let i = 0; i < k; i++) out.push(pool.splice(Math.floor(floats[i] * pool.length), 1)[0]);
  return out;
}

// Rounded down to 0.01x, so rounding never favours the player.
const floor2 = (x) => Math.floor(x * 100 + 1e-7) / 100;

function createStepsGame(game, def) {
  const multiplier = (setup, k) => (k === 0 ? 0 : Math.min(def.maxMultiplier, floor2((1 - def.houseEdge) / def.survival(setup, k))));
  // Full multiplier ladder for the UI (index k = after k safe picks).
  const ladder = (setup) => Array.from({ length: def.maxSteps(setup) + 1 }, (_, k) => multiplier(setup, k));

  function view(bet, state) {
    const settled = bet.status === 'settled';
    const k = state.picks.length - (state.outcome === 'bust' ? 1 : 0);
    const steps = def.maxSteps(state);
    return {
      betId: bet.id, game, status: bet.status, amount: bet.amount, payout: bet.payout, nonce: bet.nonce,
      ...def.publicSetup(state), picks: state.picks, safe: k,
      multiplier: multiplier(state, k), next: !settled && k < steps ? multiplier(state, k + 1) : null,
      outcome: state.outcome || null,
      layout: settled ? state.layout : undefined,
    };
  }

  const activeBet = (db, userId) => db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = ? AND status = 'active'").get(userId, game);

  function settle(db, userId, bet, state, outcome) {
    const k = state.picks.length - (outcome === 'bust' ? 1 : 0);
    const payout = outcome === 'bust' ? 0 : Math.floor(bet.amount * multiplier(state, k));
    state.outcome = outcome;
    db.prepare("UPDATE bets SET status = 'settled', payout = ?, result = ? WHERE id = ?").run(payout, JSON.stringify(state), bet.id);
    if (payout > 0) ledger.post(db, userId, 'win', payout, `${game}:${bet.id}`);
    return { ...bet, status: 'settled', payout };
  }

  // Applies one pick. Returns the outcome when the round ends, otherwise null.
  function step(state, raw) {
    const pick = def.parsePick(state, raw);
    const safe = def.isSafe(state, pick);
    state.picks.push(pick);
    if (!safe) return 'bust';
    const k = state.picks.length;
    if (k >= def.maxSteps(state) || multiplier(state, k) >= def.maxMultiplier) return 'cashout';
    return null;
  }

  function start(db, userId, body) {
    const amount = parseAmount(body.amount);
    const setup = def.setup(body);
    return tx(db, () => {
      if (activeBet(db, userId)) throw new AppError('Finish your current round first');
      const roll = placeBet(db, userId, game, amount);
      const state = { ...setup, layout: def.layout(setup, roll.floats(def.floatCount(setup))), picks: [] };
      const betId = recordBet(db, userId, game, amount, 0, roll, state, 'active');
      return { ...view(db.prepare('SELECT * FROM bets WHERE id = ?').get(betId), state), balance: ledger.balance(db, userId) };
    });
  }

  function pick(db, userId, body) {
    return tx(db, () => {
      let bet = activeBet(db, userId);
      if (!bet) throw new AppError('No active round', 404);
      const state = JSON.parse(bet.result);
      const outcome = step(state, body.pick);
      if (outcome) bet = settle(db, userId, bet, state, outcome);
      else db.prepare('UPDATE bets SET result = ? WHERE id = ?').run(JSON.stringify(state), bet.id);
      return { ...view(bet, state), balance: ledger.balance(db, userId) };
    });
  }

  function cashout(db, userId) {
    return tx(db, () => {
      let bet = activeBet(db, userId);
      if (!bet) throw new AppError('No active round', 404);
      const state = JSON.parse(bet.result);
      if (!state.picks.length) throw new AppError('Pick at least one tile first');
      bet = settle(db, userId, bet, state, 'cashout');
      return { ...view(bet, state), balance: ledger.balance(db, userId) };
    });
  }

  // Autobet: a whole round in one request. Plays the given picks in order and cashes out if all are safe.
  function auto(db, userId, body) {
    const amount = parseAmount(body.amount);
    const setup = def.setup(body);
    const picks = body.picks;
    if (!Array.isArray(picks) || picks.length < 1 || picks.length > def.maxSteps(setup)) throw new AppError(`Pick between 1 and ${def.maxSteps(setup)} tiles`);
    // Validate every pick before any money moves.
    const dry = { ...setup, layout: null, picks: [] };
    for (const p of picks) dry.picks.push(def.parsePick(dry, p));
    return tx(db, () => {
      if (activeBet(db, userId)) throw new AppError('Finish your current round first');
      const roll = placeBet(db, userId, game, amount);
      const state = { ...setup, layout: def.layout(setup, roll.floats(def.floatCount(setup))), picks: [] };
      let outcome = null;
      for (const p of dry.picks) if ((outcome = step(state, p))) break;
      state.outcome = outcome || 'cashout';
      const payout = state.outcome === 'bust' ? 0 : Math.floor(amount * multiplier(state, state.picks.length));
      const betId = recordBet(db, userId, game, amount, payout, roll, state);
      return { ...view(db.prepare('SELECT * FROM bets WHERE id = ?').get(betId), state), balance: ledger.balance(db, userId) };
    });
  }

  function active(db, userId) {
    const bet = activeBet(db, userId);
    return bet ? view(bet, JSON.parse(bet.result)) : null;
  }

  return { start, pick, cashout, auto, active, multiplier, ladder };
}

module.exports = { createStepsGame, drawDistinct, floor2 };
