// In-house slots, settled in one request: the paid spin and its whole free-spins feature are played on the
// server from the provably fair stream (one float per symbol, in order), and the client only animates the
// result. The bet row keeps a summary; the full spin can be recomputed from the seed and nonce.
const config = require('../../config');
const { tx } = require('../../db');
const { AppError } = require('../../errors');
const { parseAmount, placeBet, recordBet } = require('../common');
const bonus = require('../../bonus');
const jamboreeEngine = require('./jamboree-engine');
const cascadeEngine = require('./cascade-engine');

const engines = {
  jamboree: jamboreeEngine.createEngine(config.slots.jamboree),
  cascade: cascadeEngine.createEngine(config.slots.cascade),
};

// Bet + mode -> what the player pays. Payouts are always multiples of the base bet.
function cost(game, amount, body) {
  if (game !== 'cascade') {
    if (body.buy || body.ante) throw new AppError('This slot has no bonus buy or bonus chance bet');
    return { cost: amount, opts: {} };
  }
  const c = config.slots.cascade;
  const buy = body.buy === true, ante = body.ante === true;
  if (buy) return { cost: Math.round(amount * c.buyPrice), opts: { buy } };
  if (ante) return { cost: Math.round(amount * c.anteCost), opts: { ante } };
  return { cost: amount, opts: {} };
}

// Runs the engine on a stream of floats. Exported so a revealed seed can be re-checked.
function replay(game, stream, opts = {}) {
  return engines[game].play(() => stream.next().value, opts);
}

function play(db, userId, game, body) {
  if (!Object.hasOwn(engines, game)) throw new AppError('Unknown slot', 404);
  const amount = parseAmount(body.amount);
  const { cost: stake, opts } = cost(game, amount, body);
  if (stake > config.MAX_BET) throw new AppError(`That costs ${stake / 100} Coins: the maximum bet is ${config.MAX_BET / 100} Coins`);
  return tx(db, () => {
    // A bought feature skips the base game, so it can't be used to clear bonus wagering.
    if (opts.buy && bonus.active(db, userId)) throw new AppError('Bonus buy is not available while a bonus is active');
    const roll = placeBet(db, userId, game, stake);
    const r = replay(game, roll.stream(), opts);
    const payout = Math.floor(amount * r.multiplier + 1e-6);
    const summary = { bet: amount, ...opts, multiplier: r.multiplier, freeSpins: r.freeSpins.length, capped: r.capped };
    const betId = recordBet(db, userId, game, stake, payout, roll, summary);
    return { betId, game, bet: amount, cost: stake, payout, nonce: roll.nonce, ...r };
  });
}

// Paytables and rules for the front end.
function info() {
  const j = config.slots.jamboree, c = config.slots.cascade;
  return {
    jamboree: { maxWin: j.maxWin, pays: j.pays, lineCount: jamboreeEngine.LINES.length, lines: jamboreeEngine.LINES, scatterPays: j.scatterPays, freeSpins: j.freeSpins, retrigger: j.retrigger },
    cascade: { maxWin: c.maxWin, tiers: c.tiers, pays: c.pays, scatterPays: c.scatterPays, trigger: c.trigger, freeSpins: c.freeSpins, retrigger: c.retrigger, anteCost: c.anteCost, buyPrice: c.buyPrice, orbValues: Object.keys(c.orbs).map(Number) },
    betSizes: config.slots.betSizes,
  };
}

module.exports = { play, replay, cost, info, engines };
