// Mines: a 5x5 grid (tiles 0-24, row by row) hides 1-24 mines. Reveal tiles one at a time and cash out whenever
// you like; a mine loses the stake. Mine positions come from the bet's floats when the round starts: float i picks
// one of the tiles still free (index floor(f * remaining)), so they can be recomputed from the revealed seed.
const config = require('../config');
const { AppError } = require('../errors');
const { createStepsGame, drawDistinct } = require('./steps');

const cfg = () => config.mines;

function parseMines(v) {
  const m = Number(v);
  if (!Number.isInteger(m) || m < 1 || m > cfg().tiles - 1) throw new AppError(`Mines must be a whole number from 1 to ${cfg().tiles - 1}`);
  return m;
}

// Chance that the first k tiles you open are all safe.
function survival({ mines }, k) {
  const n = cfg().tiles;
  let p = 1;
  for (let i = 0; i < k; i++) p *= (n - mines - i) / (n - i);
  return p;
}

const mines = createStepsGame('mines', {
  get houseEdge() { return cfg().houseEdge; },
  get maxMultiplier() { return cfg().maxMultiplier; },
  setup: (body) => ({ mines: parseMines(body.mines) }),
  publicSetup: (s) => ({ mines: s.mines, tiles: cfg().tiles }),
  floatCount: (s) => s.mines,
  layout: (s, floats) => drawDistinct(floats, cfg().tiles, s.mines).sort((a, b) => a - b),
  maxSteps: (s) => cfg().tiles - s.mines,
  parsePick(state, v) {
    const t = Number(v);
    if (!Number.isInteger(t) || t < 0 || t >= cfg().tiles) throw new AppError('Pick a tile on the grid');
    if (state.picks.includes(t)) throw new AppError('That tile is already open');
    return t;
  },
  isSafe: (state, t) => !state.layout.includes(t),
  survival,
});

module.exports = { ...mines, survival, parseMines };
