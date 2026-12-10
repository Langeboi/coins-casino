// Cosmic Cascade: 6 columns x 5 rows, pays anywhere. 8+ of a symbol anywhere on screen pays; winning
// symbols vanish and the rest tumble down, new ones fall in, and it repeats until nothing wins.
// Star orbs carry a multiplier (2x-500x). They never tumble away; when a spin's tumble sequence ends with
// a win, every orb on screen is added up and the spin's win is multiplied by that sum.
// 4+ black-hole scatters: scatter pay + free spins. In free spins orb values also add to a running
// multiplier that applies to every later winning spin. 3+ scatters in free spins add more spins.
// All amounts are multiples of the total bet. Cells are a symbol name, or a number for an orb.
const { picker, round } = require('./rng');

const COLS = 6, ROWS = 5;

function createEngine(cfg) {
  const pick = { base: picker(cfg.symbols.base), ante: picker(cfg.symbols.ante), free: picker(cfg.symbols.free) };
  const orbValue = picker(cfg.orbs);
  const symbols = Object.keys(cfg.pays);

  function cell(next, mode) {
    const s = pick[mode](next());
    return s === 'orb' ? Number(orbValue(next())) : s;
  }
  // grid[col][row], row 0 at the top.
  function fill(next, mode) {
    return Array.from({ length: COLS }, () => Array.from({ length: ROWS }, () => cell(next, mode)));
  }
  function payFor(symbol, count) {
    const tiers = cfg.tiers; // minimum counts, e.g. [8, 10, 12, 15]
    let t = -1;
    for (let i = 0; i < tiers.length; i++) if (count >= tiers[i]) t = i;
    return t < 0 ? 0 : cfg.pays[symbol][t];
  }

  // One spin with its tumbles. Returns the steps (grid shown + what won on it) and the final screen.
  function tumble(next, mode) {
    let grid = fill(next, mode);
    const steps = [];
    let win = 0;
    for (;;) {
      const counts = {};
      for (const col of grid) for (const c of col) if (typeof c === 'string') counts[c] = (counts[c] || 0) + 1;
      const wins = [];
      for (const s of symbols) {
        const pay = payFor(s, counts[s] || 0);
        if (pay) wins.push({ symbol: s, count: counts[s], pay });
      }
      steps.push({ grid, wins });
      if (!wins.length) break;
      win += wins.reduce((a, w) => a + w.pay, 0);
      const gone = new Set(wins.map((w) => w.symbol));
      grid = grid.map((col) => {
        const kept = col.filter((c) => !gone.has(c));
        const fresh = Array.from({ length: ROWS - kept.length }, () => cell(next, mode));
        return [...fresh, ...kept];
      });
    }
    const final = steps[steps.length - 1].grid;
    let orbs = 0, scatters = 0;
    for (const col of final) for (const c of col) { if (typeof c === 'number') orbs += c; else if (c === 'scatter') scatters++; }
    return { steps, win, orbs, scatters };
  }

  function freeSpins(next, count, total, out) {
    let left = count, played = 0, multi = 0;
    while (left > 0 && total < cfg.maxWin && played < cfg.maxFreeSpins) {
      left--; played++;
      const t = tumble(next, 'free');
      let win = t.win;
      if (win > 0 && t.orbs > 0) multi += t.orbs;
      if (win > 0 && multi > 0) win *= multi;
      const extra = t.scatters >= cfg.retrigger.scatters ? cfg.retrigger.spins : 0;
      left += extra;
      total += win;
      out.push({ steps: t.steps, tumbleWin: round(t.win), orbs: t.orbs, multiplier: multi, win: round(win), extraSpins: extra });
    }
    return total;
  }

  // buy: skip the base spin and start the free spins directly (costs cfg.buyPrice x bet).
  // ante: the bet costs cfg.anteCost x bet and the base spin uses reels with more scatters.
  function play(next, { buy = false, ante = false } = {}) {
    const out = { buy, ante: ante && !buy, freeSpins: [] };
    let total = 0;
    let award = 0;
    if (buy) {
      award = cfg.freeSpins;
    } else {
      const t = tumble(next, ante ? 'ante' : 'base');
      const win = t.win > 0 && t.orbs > 0 ? t.win * t.orbs : t.win;
      const scatterPay = cfg.scatterPays[Math.min(t.scatters, 6)] || 0;
      total = win + scatterPay;
      award = t.scatters >= cfg.trigger ? cfg.freeSpins : 0;
      Object.assign(out, { steps: t.steps, tumbleWin: round(t.win), orbs: t.orbs, scatters: t.scatters, scatterPay, baseWin: round(total) });
    }
    out.freeSpinsAwarded = award;
    if (award) total = freeSpins(next, award, total, out.freeSpins);
    out.capped = total >= cfg.maxWin;
    out.multiplier = round(Math.min(total, cfg.maxWin));
    return out;
  }

  return { play, tumble, fill, payFor };
}

module.exports = { createEngine, COLS, ROWS };
