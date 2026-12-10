// Helpers shared by the slot engines. Engines take `next`, a function returning floats in [0,1):
// the provably fair stream in a real bet, a fast seeded generator in simulations.

// Picks from { key: weight } with one float.
function picker(weights) {
  const keys = Object.keys(weights);
  const cum = [];
  let total = 0;
  for (const k of keys) { total += weights[k]; cum.push(total); }
  return (f) => {
    const x = f * total;
    for (let i = 0; i < cum.length; i++) if (x < cum[i]) return keys[i];
    return keys[keys.length - 1];
  };
}

// Seeded 32-bit generator (mulberry32) for simulations. Same resolution as the fair stream (32-bit floats).
function seeded(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rounds a bet multiplier so float noise never leaks into payouts.
const round = (x) => Math.round(x * 1e6) / 1e6;

module.exports = { picker, seeded, round };
