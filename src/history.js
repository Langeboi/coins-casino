// Player bet history, personal stats and seed history (the "My bets" and "Fairness" pages).
// Everything is per player and only covers settled bets: an active blackjack hand holds the dealer's hidden card.
const { AppError } = require('./errors');

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const GAME = /^[a-z][a-z0-9_-]{0,31}$/;

// Shared filters: ?game=dice&from=2026-12-01&to=2026-12-12&outcome=win|loss (dates are UTC days, inclusive).
function filters(userId, q = {}) {
  const where = ["b.user_id = ?", "b.status = 'settled'"];
  const args = [userId];
  if (q.game) {
    if (!GAME.test(String(q.game))) throw new AppError('Unknown game');
    where.push('b.game = ?'); args.push(String(q.game));
  }
  if (q.from) {
    if (!DAY.test(String(q.from))) throw new AppError('Dates look like 2026-12-01');
    where.push('b.created_at >= ?'); args.push(`${q.from} 00:00:00`);
  }
  if (q.to) {
    if (!DAY.test(String(q.to))) throw new AppError('Dates look like 2026-12-01');
    where.push('b.created_at <= ?'); args.push(`${q.to} 23:59:59`);
  }
  if (q.outcome === 'win') where.push('b.payout > b.amount');
  else if (q.outcome === 'loss') where.push('b.payout < b.amount');
  else if (q.outcome === 'push') where.push('b.payout = b.amount');
  else if (q.outcome) throw new AppError('Outcome must be win, loss or push');
  return { sql: where.join(' AND '), args };
}

// How a bet's result can be recomputed. Shared-table games (roulette, crash) use a per-round seed that is
// revealed in the result; everything else uses the player's own seed pair, revealed when they rotate it.
function fairInfo(b) {
  const result = typeof b.result === 'string' ? JSON.parse(b.result) : b.result;
  // Coinflip: both players' client seeds, nonce = game id. Jackpot: the entries hash, nonce = round id.
  if (b.game === 'coinflip' && result?.serverSeed) {
    return { kind: 'round', serverSeed: result.serverSeed, clientSeed: `${result.creatorSeed}:${result.joinerSeed}`, nonce: result.game, serverSeedHash: result.serverSeedHash, revealed: true };
  }
  if (b.game === 'jackpot' && result?.serverSeed) {
    return { kind: 'round', serverSeed: result.serverSeed, clientSeed: result.entriesHash, nonce: result.round, serverSeedHash: result.serverSeedHash, revealed: true };
  }
  if (result && result.serverSeed && result.round !== undefined) {
    return { kind: 'round', serverSeed: result.serverSeed, clientSeed: b.game, nonce: result.round, revealed: true };
  }
  const revealed = !b.seed_active;
  return {
    kind: 'player', seedId: b.seed_id, serverSeedHash: b.server_seed_hash, clientSeed: b.client_seed, nonce: b.nonce,
    revealed, serverSeed: revealed ? b.server_seed : null,
  };
}

const row = (b) => ({
  id: b.id, game: b.game, amount: b.amount, payout: b.payout, profit: b.payout - b.amount,
  multiplier: b.amount ? Math.round((b.payout / b.amount) * 10000) / 10000 : 0,
  nonce: b.nonce, createdAt: b.created_at, result: JSON.parse(b.result), fair: fairInfo(b),
});

const BET_COLS = `b.id, b.game, b.amount, b.payout, b.nonce, b.result, b.created_at, b.seed_id,
  s.server_seed, s.server_seed_hash, s.client_seed, s.active AS seed_active`;

function list(db, userId, q = {}) {
  const f = filters(userId, q);
  const pageSize = Math.min(100, Math.max(5, Number.parseInt(q.pageSize, 10) || 25));
  const page = Math.max(1, Number.parseInt(q.page, 10) || 1);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM bets b WHERE ${f.sql}`).get(...f.args).n;
  const rows = db.prepare(`SELECT ${BET_COLS} FROM bets b JOIN seeds s ON s.id = b.seed_id WHERE ${f.sql}
    ORDER BY b.id DESC LIMIT ? OFFSET ?`).all(...f.args, pageSize, (page - 1) * pageSize);
  return { bets: rows.map(row), total, page, pageSize, pages: Math.max(1, Math.ceil(total / pageSize)) };
}

function one(db, userId, id) {
  const b = db.prepare(`SELECT ${BET_COLS} FROM bets b JOIN seeds s ON s.id = b.seed_id
    WHERE b.id = ? AND b.user_id = ? AND b.status = 'settled'`).get(Number(id), userId);
  if (!b) throw new AppError('Bet not found', 404);
  return row(b);
}

// Totals, per-game breakdown and a day-by-day profit series (with running total) for the chart.
function stats(db, userId, q = {}) {
  const f = filters(userId, q);
  const t = db.prepare(`SELECT COUNT(*) AS bets, COALESCE(SUM(amount), 0) AS wagered, COALESCE(SUM(payout), 0) AS paidOut,
    COALESCE(SUM(payout > amount), 0) AS wins, COALESCE(SUM(payout < amount), 0) AS losses,
    COALESCE(MAX(payout - amount), 0) AS biggestWin, COALESCE(MIN(payout - amount), 0) AS biggestLoss,
    COALESCE(MAX(CASE WHEN amount > 0 THEN CAST(payout AS REAL) / amount END), 0) AS bestMultiplier
    FROM bets b WHERE ${f.sql}`).get(...f.args);
  const games = db.prepare(`SELECT game, COUNT(*) AS bets, SUM(amount) AS wagered, SUM(payout) AS paidOut, SUM(payout > amount) AS wins,
    MAX(payout - amount) AS biggestWin FROM bets b WHERE ${f.sql} GROUP BY game ORDER BY wagered DESC`).all(...f.args)
    .map((g) => ({ ...g, net: g.paidOut - g.wagered, biggestWin: Math.max(0, g.biggestWin), winRate: g.bets ? g.wins / g.bets : 0 }));
  let running = 0;
  const series = db.prepare(`SELECT date(created_at) AS day, COUNT(*) AS bets, SUM(amount) AS wagered, SUM(payout) - SUM(amount) AS net
    FROM bets b WHERE ${f.sql} GROUP BY day ORDER BY day`).all(...f.args)
    .map((d) => { running += d.net; return { ...d, cumulative: running }; });
  return {
    totals: { ...t, net: t.paidOut - t.wagered, winRate: t.bets ? t.wins / t.bets : 0, biggestWin: Math.max(0, t.biggestWin), biggestLoss: Math.min(0, t.biggestLoss) },
    games, series,
    played: db.prepare("SELECT DISTINCT game FROM bets WHERE user_id = ? AND status = 'settled' ORDER BY game").all(userId).map((r) => r.game),
  };
}

// The active seed pair plus the last revealed ones, with how many bets each covered.
function seeds(db, userId, fair) {
  const active = fair.publicSeed(db, userId);
  const previous = db.prepare(`SELECT s.id, s.server_seed, s.server_seed_hash, s.client_seed, s.nonce, s.revealed_at,
      (SELECT COUNT(*) FROM bets b WHERE b.seed_id = s.id AND b.game NOT IN ('roulette', 'crash', 'mega', 'coinflip', 'jackpot')) AS bets
    FROM seeds s WHERE s.user_id = ? AND s.active = 0 ORDER BY s.id DESC LIMIT 20`).all(userId)
    .map((s) => ({ id: s.id, serverSeed: s.server_seed, serverSeedHash: s.server_seed_hash, clientSeed: s.client_seed, nonces: s.nonce, revealedAt: s.revealed_at, bets: s.bets }));
  return { active, previous };
}

module.exports = { list, one, stats, seeds, fairInfo };
