// Measures the RTP of every in-house slot mode.
//   node scripts/slots-rtp.js [spins] [features] [seed]
// RTP = (base game return + P(free spins) x average free-spins win) / cost.
// Jelly Jamboree's base game is computed exactly (every cell is independent); everything else is simulated
// with a seeded generator, and the feature is simulated on its own because it holds most of the variance.
const config = require('../src/config');
const { seeded } = require('../src/games/slots/rng');
const jbEngine = require('../src/games/slots/jamboree-engine');
const ccEngine = require('../src/games/slots/cascade-engine');
const cvEngine = require('../src/games/slots/carnival-engine');

const meanSe = (sum, sq, n) => ({ mean: sum / n, se: Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2) / n) });

// Exact return of Jamboree's lines and scatter pays, and the chance of free spins.
function jamboreeBase(cfg = config.slots.jamboree) {
  const P = cfg.reels.base.map((w) => { const t = Object.values(w).reduce((a, b) => a + b, 0); return Object.fromEntries(Object.entries(w).map(([k, v]) => [k, v / t])); });
  let lines = 0;
  for (const s of Object.keys(cfg.pays)) {
    const m = P.map((p) => p[s] + (p.wild || 0));
    for (let n = 3; n <= 5; n++) {
      let pr = P[0][s];
      for (let r = 1; r < n; r++) pr *= m[r];
      if (n < 5) pr *= 1 - m[n];
      lines += pr * cfg.pays[s][n - 3]; // every line has the same odds; 20 lines x line bet (1/20) = 1
    }
  }
  let dist = [1]; // number of scatters over the 15 cells
  for (const p of P) for (let y = 0; y < 3; y++) {
    const nd = Array(dist.length + 1).fill(0);
    dist.forEach((v, k) => { nd[k] += v * (1 - p.scatter); nd[k + 1] += v * p.scatter; });
    dist = nd;
  }
  let scatter = 0, trigger = 0;
  dist.forEach((v, k) => { scatter += v * (cfg.scatterPays[Math.min(k, 5)] || 0); if (k >= 3) trigger += v; });
  return { lines, scatter, trigger };
}

function jamboreeFeature(features, seed, cfg = config.slots.jamboree) {
  const e = jbEngine.createEngine(cfg);
  const next = seeded(seed);
  let sum = 0, sq = 0, max = 0;
  for (let i = 0; i < features; i++) {
    let r;
    do r = e.play(next); while (!r.freeSpinsAwarded);
    const f = r.multiplier - r.baseWin;
    sum += f; sq += f * f; if (r.multiplier > max) max = r.multiplier;
  }
  return { ...meanSe(sum, sq, features), max };
}

function cascadeFeature(features, seed, cfg = config.slots.cascade) {
  const e = ccEngine.createEngine(cfg);
  const next = seeded(seed);
  let sum = 0, sq = 0, max = 0;
  for (let i = 0; i < features; i++) { const m = e.play(next, { buy: true }).multiplier; sum += m; sq += m * m; if (m > max) max = m; }
  return { ...meanSe(sum, sq, features), max };
}

// Base game only (feature value counted separately): average base win, trigger rate, hit rate.
function cascadeBase(spins, seed, ante, cfg = config.slots.cascade) {
  const e = ccEngine.createEngine({ ...cfg, freeSpins: 0 }); // award 0 spins: measure the base game alone
  const next = seeded(seed);
  let sum = 0, sq = 0, trig = 0, hits = 0;
  for (let i = 0; i < spins; i++) {
    const r = e.play(next, { ante });
    sum += r.baseWin; sq += r.baseWin ** 2;
    if (r.scatters >= cfg.trigger) trig++;
    if (r.baseWin > 0) hits++;
  }
  return { ...meanSe(sum, sq, spins), trigger: trig / spins, hitRate: hits / spins };
}

// Midnight Carnival: base game alone, then the feature for each number of free spins it can award,
// then every bonus buy tier.
function carnivalBase(spins, seed, cfg = config.slots.carnival) {
  const e = cvEngine.createEngine({ ...cfg, freeSpins: {} });
  const next = seeded(seed);
  let sum = 0, sq = 0, hits = 0;
  const triggers = {};
  for (let i = 0; i < spins; i++) {
    const r = e.play(next);
    sum += r.baseWin; sq += r.baseWin ** 2;
    if (r.baseWin > 0) hits++;
    const award = cfg.freeSpins[Math.min(r.scatters, 6)];
    if (award) triggers[award] = (triggers[award] || 0) + 1 / spins;
  }
  return { ...meanSe(sum, sq, spins), triggers, hitRate: hits / spins };
}
// tier: a buyTiers entry, or { spins: n, startWilds: 0 } for a naturally triggered feature.
function carnivalFeature(tier, features, seed, cfg = config.slots.carnival) {
  const e = cvEngine.createEngine({ ...cfg, buyTiers: { t: tier } });
  const next = seeded(seed);
  let sum = 0, sq = 0, max = 0;
  for (let i = 0; i < features; i++) { const m = e.play(next, { buy: 't' }).multiplier; sum += m; sq += m * m; if (m > max) max = m; }
  return { ...meanSe(sum, sq, features), max };
}

function report({ spins = 1_000_000, features = 100_000, seed = 7 } = {}) {
  const out = [];
  const jb = jamboreeBase();
  const jf = jamboreeFeature(features, seed);
  out.push({ game: 'jamboree', mode: 'normal', rtp: jb.lines + jb.scatter + jb.trigger * jf.mean, se: jb.trigger * jf.se, base: jb.lines + jb.scatter, trigger: jb.trigger, feature: jf.mean, max: jf.max });
  const c = config.slots.cascade;
  const cf = cascadeFeature(features, seed + 1);
  out.push({ game: 'cascade', mode: 'bonus buy', rtp: cf.mean / c.buyPrice, se: cf.se / c.buyPrice, base: 0, trigger: 1, feature: cf.mean, max: cf.max });
  for (const [mode, ante, cost] of [['normal', false, 1], ['bonus chance', true, c.anteCost]]) {
    const b = cascadeBase(spins, seed + (ante ? 3 : 2), ante);
    out.push({ game: 'cascade', mode, rtp: (b.mean + b.trigger * cf.mean) / cost, se: Math.hypot(b.se, b.trigger * cf.se) / cost, base: b.mean / cost, trigger: b.trigger, feature: cf.mean, hitRate: b.hitRate });
  }
  const m = config.slots.carnival;
  for (const [name, tier] of Object.entries(m.buyTiers)) {
    const f = carnivalFeature(tier, Math.round(features / 2), seed + 20 + tier.price);
    out.push({ game: 'carnival', mode: `buy ${name} ${tier.price}x`, rtp: f.mean / tier.price, se: f.se / tier.price, base: 0, trigger: 1, feature: f.mean, max: f.max });
  }
  const mb = carnivalBase(spins, seed + 4);
  let feat = 0, featSe2 = 0, trig = 0;
  for (const [k, p] of Object.entries(mb.triggers)) {
    const f = carnivalFeature({ spins: Number(k), startWilds: 0 }, Math.round(features / 2), seed + 10 + Number(k));
    feat += p * f.mean; featSe2 += (p * f.se) ** 2; trig += p;
  }
  out.push({ game: 'carnival', mode: 'normal', rtp: mb.mean + feat, se: Math.sqrt(mb.se ** 2 + featSe2), base: mb.mean, trigger: trig, feature: feat / trig, hitRate: mb.hitRate });
  return out;
}

if (require.main === module) {
  const [spins, features, seed] = process.argv.slice(2).map(Number);
  for (const r of report({ spins: spins || undefined, features: features || undefined, seed: seed || undefined })) {
    console.log(`${r.game.padEnd(9)} ${r.mode.padEnd(13)} RTP ${(r.rtp * 100).toFixed(2)}% ±${(r.se * 100).toFixed(2)}  base ${(r.base * 100).toFixed(1)}%  free spins 1 in ${Math.round(1 / r.trigger)}, avg ${r.feature.toFixed(1)}x`);
  }
}

module.exports = { report, jamboreeBase, jamboreeFeature, cascadeFeature, cascadeBase, carnivalBase, carnivalFeature };
