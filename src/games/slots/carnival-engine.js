// Midnight Carnival: 6 reels whose heights change every spin (up to 4 x 6 x 6 x 6 x 6 x 3 = 15,552 ways).
// Ways pay left to right from reel 1, 3+ reels in a row. Cursed cards land on reels 2-5 and flip into wilds
// carrying x2-x10; wild multipliers on the same way multiply each other (per reel, the symbol count plus the
// wild multipliers, then the product across reels).
// 3+ big-top scatters: free spins. In free spins every reel opens to full height and each cursed wild stays
// on its spot until the feature ends. 3+ scatters in free spins add more spins.
// All amounts are multiples of the total bet. Cells are a symbol name, or a number for a wild's multiplier.
const { picker, round } = require('./rng');

const REELS = 6;

function createEngine(cfg) {
  const pick = { base: cfg.symbols.base.map(picker), free: cfg.symbols.free.map(picker) };
  const heightPick = cfg.heights.map(picker);
  const curse = { base: picker(cfg.curse.base), free: picker(cfg.curse.free) };
  const symbols = Object.keys(cfg.pays);
  const tierCurse = Object.fromEntries(Object.entries(cfg.buyTiers).map(([k, t]) => [k, picker(t.startCurse || cfg.curse.free)]));

  // Reel heights: one float per reel (free spins use full height but still read the float).
  function heights(next, mode) {
    return cfg.maxHeights.map((max, r) => { const h = Number(heightPick[r](next())); return mode === 'free' ? max : h; });
  }
  // One float per cell, plus one for each cursed card's multiplier. Sticky wilds sit on top of what landed.
  function spinGrid(next, mode, sticky) {
    const hs = heights(next, mode);
    const cursed = [];
    const grid = hs.map((h, r) => Array.from({ length: h }, (_, y) => {
      let c = pick[mode][r](next());
      if (c === 'curse') { c = Number(curse[mode](next())); cursed.push([r, y]); }
      if (sticky && sticky[r][y]) return sticky[r][y];
      return c;
    }));
    return { grid, cursed: cursed.filter(([r, y]) => !(sticky && sticky[r][y])) };
  }

  function evaluate(grid) {
    const wins = [];
    let total = 0;
    for (const s of symbols) {
      let ways = 1, n = 0;
      for (let r = 0; r < REELS; r++) {
        let w = 0;
        for (const c of grid[r]) w += c === s ? 1 : r > 0 && typeof c === 'number' ? c : 0;
        if (!w) break;
        ways *= w; n++;
      }
      if (n >= 3) {
        const pay = cfg.pays[s][n - 3] * ways;
        wins.push({ symbol: s, reels: n, ways, pay: round(pay) });
        total += pay;
      }
    }
    let scatters = 0;
    for (const col of grid) for (const c of col) if (c === 'scatter') scatters++;
    return { wins, total, scatters };
  }

  // Bought tiers can start with cursed wilds already stuck on reels 2-5 (spots and values from the stream).
  function startWilds(next, tier, sticky) {
    const placed = [];
    const n = tier ? cfg.buyTiers[tier].startWilds || 0 : 0;
    while (placed.length < n) {
      const r = 1 + Math.floor(next() * 4);
      const y = Math.floor(next() * cfg.maxHeights[r]);
      const m = Number(tierCurse[tier](next()));
      if (sticky[r][y]) continue;
      sticky[r][y] = m;
      placed.push([r, y, m]);
    }
    return placed;
  }

  function freeSpins(next, count, total, out, tier) {
    const sticky = cfg.maxHeights.map((h) => Array(h).fill(0));
    out.startWilds = startWilds(next, tier, sticky);
    let left = count, played = 0;
    while (left > 0 && total < cfg.maxWin && played < cfg.maxFreeSpins) {
      left--; played++;
      const { grid, cursed } = spinGrid(next, 'free', sticky);
      for (const [r, y] of cursed) sticky[r][y] = grid[r][y];
      const e = evaluate(grid);
      const extra = e.scatters >= cfg.retrigger.scatters ? cfg.retrigger.spins : 0;
      left += extra;
      total += e.total;
      out.spins.push({ grid, cursed, wins: e.wins, win: round(e.total), scatters: e.scatters, extraSpins: extra });
    }
    return total;
  }

  // buy: a tier name from cfg.buyTiers (or true for "normal"): skip the base spin and start the free spins.
  function play(next, { buy = false } = {}) {
    const tier = buy === true ? 'normal' : buy || null;
    const out = { buy: tier, freeSpins: [] };
    let total = 0, award;
    if (tier) award = cfg.buyTiers[tier].spins;
    else {
      const { grid, cursed } = spinGrid(next, 'base');
      const e = evaluate(grid);
      total = e.total;
      award = cfg.freeSpins[Math.min(e.scatters, 6)] || 0;
      Object.assign(out, { grid, cursed, wins: e.wins, scatters: e.scatters, baseWin: round(total) });
    }
    out.freeSpinsAwarded = award;
    if (award) {
      const fs = { spins: out.freeSpins };
      total = freeSpins(next, award, total, fs, tier);
      out.startWilds = fs.startWilds;
    }
    out.capped = total >= cfg.maxWin;
    out.multiplier = round(Math.min(total, cfg.maxWin));
    return out;
  }

  return { play, spinGrid, evaluate };
}

module.exports = { createEngine, REELS };
