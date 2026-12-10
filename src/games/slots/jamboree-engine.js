// Jelly Jamboree: 5 reels x 3 rows, 20 fixed lines, pays left to right from reel 1.
// Wild (jam jar) lands on reels 2-4 and stands in for everything but the scatter.
// 3+ scatters (party poppers) anywhere: scatter pay + free spins. In free spins every wild that lands
// sticks to its spot until the feature ends ("Sticky Jam"). 3+ scatters in free spins add more spins.
// All amounts are multiples of the total bet.
const { picker, round } = require('./rng');

const REELS = 5, ROWS = 3;
// Row of each reel for every line (0 = top).
const LINES = [
  [1, 1, 1, 1, 1], [0, 0, 0, 0, 0], [2, 2, 2, 2, 2], [0, 1, 2, 1, 0], [2, 1, 0, 1, 2],
  [0, 0, 1, 2, 2], [2, 2, 1, 0, 0], [1, 0, 0, 0, 1], [1, 2, 2, 2, 1], [1, 0, 1, 2, 1],
  [1, 2, 1, 0, 1], [0, 1, 1, 1, 0], [2, 1, 1, 1, 2], [0, 1, 0, 1, 0], [2, 1, 2, 1, 2],
  [1, 1, 0, 1, 1], [1, 1, 2, 1, 1], [0, 0, 2, 0, 0], [2, 2, 0, 2, 2], [0, 2, 2, 2, 0],
];

function createEngine(cfg) {
  const pick = { base: cfg.reels.base.map(picker), free: cfg.reels.free.map(picker) };
  const lineBet = 1 / LINES.length;

  // grid[reel][row]. One float per cell, always, so the stream position never depends on sticky wilds.
  function spinGrid(next, mode, sticky) {
    const grid = [];
    for (let r = 0; r < REELS; r++) {
      const col = [];
      for (let y = 0; y < ROWS; y++) {
        const s = pick[mode][r](next());
        col.push(sticky && sticky[r][y] ? 'wild' : s);
      }
      grid.push(col);
    }
    return grid;
  }

  function evaluate(grid) {
    const wins = [];
    let total = 0;
    LINES.forEach((line, i) => {
      const first = grid[0][line[0]];
      if (first === 'scatter' || first === 'wild') return; // reel 1 never shows wilds
      let n = 1;
      while (n < REELS) {
        const s = grid[n][line[n]];
        if (s !== first && s !== 'wild') break;
        n++;
      }
      const pay = n >= 3 ? cfg.pays[first][n - 3] : 0;
      if (pay) { wins.push({ line: i, symbol: first, count: n, pay: round(pay * lineBet) }); total += pay * lineBet; }
    });
    let scatters = 0;
    const scatterCells = [];
    for (let r = 0; r < REELS; r++) for (let y = 0; y < ROWS; y++) if (grid[r][y] === 'scatter') { scatters++; scatterCells.push([r, y]); }
    return { wins, total, scatters, scatterCells };
  }

  // Plays one paid spin and its whole free-spins feature. Returns everything the client animates.
  function play(next) {
    const cap = cfg.maxWin;
    const baseGrid = spinGrid(next, 'base');
    const base = evaluate(baseGrid);
    const scatterPay = cfg.scatterPays[Math.min(base.scatters, REELS)] || 0;
    let total = base.total + scatterPay;
    const out = { grid: baseGrid, wins: base.wins, scatters: base.scatters, scatterCells: base.scatterCells, scatterPay, baseWin: round(total), freeSpins: [] };
    let left = cfg.freeSpins[Math.min(base.scatters, REELS)] || 0;
    out.freeSpinsAwarded = left;
    const sticky = Array.from({ length: REELS }, () => Array(ROWS).fill(false));
    let played = 0;
    while (left > 0 && total < cap && played < cfg.maxFreeSpins) {
      left--; played++;
      const grid = spinGrid(next, 'free', sticky);
      const newWilds = [];
      for (let r = 0; r < REELS; r++) for (let y = 0; y < ROWS; y++) if (grid[r][y] === 'wild' && !sticky[r][y]) { sticky[r][y] = true; newWilds.push([r, y]); }
      const e = evaluate(grid);
      const extra = e.scatters >= 3 ? cfg.retrigger : 0;
      left += extra;
      total += e.total;
      out.freeSpins.push({ grid, wins: e.wins, win: round(e.total), newWilds, scatterCells: e.scatterCells, extraSpins: extra });
    }
    out.capped = total >= cap;
    out.multiplier = round(Math.min(total, cap));
    return out;
  }

  return { play, spinGrid, evaluate };
}

module.exports = { createEngine, LINES, REELS, ROWS };
