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
const carnivalEngine = require('./carnival-engine');

const engines = {
  jamboree: jamboreeEngine.createEngine(config.slots.jamboree),
  cascade: cascadeEngine.createEngine(config.slots.cascade),
  carnival: carnivalEngine.createEngine(config.slots.carnival),
};

// Bet + mode -> what the player pays. Payouts are always multiples of the base bet.
function cost(game, amount, body) {
  const c = config.slots[game];
  const ante = body.ante === true;
  if (c.buyTiers && body.buy) {
    // Tiered bonus buy: buy is a tier name, or true for the first tier.
    const tier = body.buy === true ? Object.keys(c.buyTiers)[0] : body.buy;
    if (typeof tier !== 'string' || !Object.hasOwn(c.buyTiers, tier)) throw new AppError(`Bonus buy must be one of ${Object.keys(c.buyTiers).join(', ')}`);
    return { cost: Math.round(amount * c.buyTiers[tier].price), opts: { buy: tier } };
  }
  const buy = body.buy === true;
  if ((buy && !c.buyPrice) || (ante && !c.anteCost)) throw new AppError(buy ? 'This slot has no bonus buy' : 'This slot has no bonus chance bet');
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
  const j = config.slots.jamboree, c = config.slots.cascade, m = config.slots.carnival;
  return {
    jamboree: { maxWin: j.maxWin, pays: j.pays, lineCount: jamboreeEngine.LINES.length, lines: jamboreeEngine.LINES, scatterPays: j.scatterPays, freeSpins: j.freeSpins, retrigger: j.retrigger },
    cascade: { maxWin: c.maxWin, tiers: c.tiers, pays: c.pays, scatterPays: c.scatterPays, trigger: c.trigger, freeSpins: c.freeSpins, retrigger: c.retrigger, anteCost: c.anteCost, buyPrice: c.buyPrice, orbValues: Object.keys(c.orbs).map(Number) },
    carnival: { maxWin: m.maxWin, maxHeights: m.maxHeights, pays: m.pays, freeSpins: m.freeSpins, retrigger: m.retrigger, buyTiers: m.buyTiers, curseValues: Object.keys(m.curse.base).map(Number) },
    betSizes: config.slots.betSizes,
  };
}

module.exports = { play, replay, cost, info, engines };
