// Towers: climb config.towers.rows rows, picking one tile per row (bottom row first). Each difficulty sets how many
// tiles a row has and how many of them hide a skull. Cash out after any row; a skull loses the stake.
// Layout: for each row in turn, float j picks one of that row's tiles still free (floor(f * remaining)) as a skull.
const config = require('../config');
const { AppError } = require('../errors');
const { createStepsGame, drawDistinct } = require('./steps');

const cfg = () => config.towers;

function difficulty(v) {
  const d = cfg().difficulties[v];
  if (!d || !Object.hasOwn(cfg().difficulties, v)) throw new AppError(`Difficulty must be one of ${Object.keys(cfg().difficulties).join(', ')}`);
  return d;
}

const survival = ({ difficulty: name }, k) => {
  const { tiles, bombs } = difficulty(name);
  return ((tiles - bombs) / tiles) ** k;
};

const towers = createStepsGame('towers', {
  get houseEdge() { return cfg().houseEdge; },
  get maxMultiplier() { return cfg().maxMultiplier; },
  setup(body) {
    const { tiles, bombs } = difficulty(body.difficulty);
    return { difficulty: body.difficulty, tiles, bombs };
  },
  publicSetup: (s) => ({ difficulty: s.difficulty, tiles: s.tiles, bombs: s.bombs, rows: cfg().rows }),
  floatCount: (s) => cfg().rows * s.bombs,
  layout(s, floats) {
    return Array.from({ length: cfg().rows }, (_, r) => drawDistinct(floats.slice(r * s.bombs, (r + 1) * s.bombs), s.tiles, s.bombs).sort((a, b) => a - b));
  },
  maxSteps: () => cfg().rows,
  parsePick(state, v) {
    const c = Number(v);
    if (!Number.isInteger(c) || c < 0 || c >= state.tiles) throw new AppError(`Pick a tile from 0 to ${state.tiles - 1}`);
    return c;
  },
  isSafe: (state, c) => !state.layout[state.picks.length].includes(c),
  survival,
});

module.exports = { ...towers, survival };
