// PvP coinflip. A player opens a game with a stake and a side (heads or tails); anyone can join by matching
// the stake, and the winner takes both stakes minus the house cut (config.pvp.houseCut, 5%). If nobody joins,
// the creator can call the house bot, which takes the other side on the same terms, or cancel for a refund.
//
// Provably fair: each game gets its own server seed, and its SHA-256 hash is public from the moment the
// game is opened. The result uses both players' client seeds (the bot's is "house"), so neither the site nor
// the creator can know it before someone joins:
//   f = first float of HMAC-SHA256(serverSeed, "<creatorClientSeed>:<joinerClientSeed>:<gameId>:0")
//   heads if f < 0.5, tails otherwise.
// The server seed is revealed when the game is decided.
const crypto = require('node:crypto');
const config = require('../config');
const ledger = require('../ledger');
const fair = require('../fair');
const vip = require('../vip');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount } = require('./common');
const { displayName, assertCanPlay, countWager, rakeOf, changeFeed } = require('./pvp');

const SIDES = ['heads', 'tails'];
const BOT_NAME = 'House bot';
const BOT_SEED = 'house';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS coinflip_games (
  id INTEGER PRIMARY KEY,
  creator_id INTEGER NOT NULL REFERENCES users(id),
  creator_side TEXT NOT NULL,           -- heads | tails
  amount INTEGER NOT NULL,              -- each player's stake, cents
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  creator_seed TEXT NOT NULL,           -- creator's client seed when the game was opened
  joiner_id INTEGER REFERENCES users(id), -- NULL when the house bot joined
  joiner_bot INTEGER NOT NULL DEFAULT 0,
  joiner_seed TEXT,
  status TEXT NOT NULL DEFAULT 'open',  -- open | done | cancelled
  result TEXT,                          -- heads | tails
  winner_id INTEGER,                    -- NULL when the bot won
  payout INTEGER NOT NULL DEFAULT 0,
  rake INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,          -- epoch ms
  finished_at INTEGER
);
CREATE INDEX IF NOT EXISTS coinflip_status ON coinflip_games(status, id);
`;

const flip = (serverSeed, creatorSeed, joinerSeed, id) => (fair.take(serverSeed, `${creatorSeed}:${joinerSeed}`, id, 1)[0] < 0.5 ? 'heads' : 'tails');

function createCoinflip(db, { now = Date.now } = {}) {
  db.exec(SCHEMA);
  const cfg = config.coinflip;
  const feed = changeFeed('coinflip');
  const nameOf = (id) => {
    if (id == null) return BOT_NAME;
    const u = db.prepare('SELECT first_name, last_name FROM users WHERE id = ?').get(id);
    return u ? displayName(u.first_name, u.last_name) : 'Player';
  };
  const levelOf = (id) => (id == null ? null : vip.level(db, id).level);
  const get = (id) => db.prepare('SELECT * FROM coinflip_games WHERE id = ?').get(Number(id));

  function create(userId, body) {
    const amount = parseAmount(body.amount);
    const side = String(body.side || '').toLowerCase();
    if (!SIDES.includes(side)) throw new AppError('Pick heads or tails');
    const out = tx(db, () => {
      assertCanPlay(db, userId);
      const open = db.prepare("SELECT COUNT(*) AS n FROM coinflip_games WHERE creator_id = ? AND status = 'open'").get(userId).n;
      if (open >= cfg.maxOpenPerPlayer) throw new AppError(`You can have ${cfg.maxOpenPerPlayer} open coinflips at a time`);
      const seed = crypto.randomBytes(32).toString('hex');
      const id = Number(db.prepare('INSERT INTO coinflip_games (creator_id, creator_side, amount, server_seed, server_seed_hash, creator_seed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(userId, side, amount, seed, fair.sha256(seed), fair.getActiveSeed(db, userId).client_seed, now()).lastInsertRowid);
      ledger.post(db, userId, 'bet', -amount, `coinflip:${id}`);
      return id;
    });
    feed.changed();
    return { game: view(get(out), userId), balance: ledger.balance(db, userId) };
  }

  // Inside a transaction: decide an open game against joinerId (null = house bot).
  function decide(g, joinerId) {
    const joinerSeed = joinerId == null ? BOT_SEED : fair.getActiveSeed(db, joinerId).client_seed;
    const result = flip(g.server_seed, g.creator_seed, joinerSeed, g.id);
    const creatorWins = result === g.creator_side;
    const winnerId = creatorWins ? g.creator_id : joinerId;
    const pot = 2 * g.amount;
    const rake = rakeOf(pot);
    const payout = pot - rake;
    const t = now();
    db.prepare(`UPDATE coinflip_games SET joiner_id = ?, joiner_bot = ?, joiner_seed = ?, status = 'done', result = ?, winner_id = ?, payout = ?, rake = ?, finished_at = ?
      WHERE id = ? AND status = 'open'`).run(joinerId, joinerId == null ? 1 : 0, joinerSeed, result, winnerId, payout, rake, t, g.id);
    const players = [[g.creator_id, g.creator_side]];
    if (joinerId != null) players.push([joinerId, g.creator_side === 'heads' ? 'tails' : 'heads']);
    for (const [uid, side] of players) {
      countWager(db, uid, g.amount, 'coinflip');
      const won = uid === winnerId;
      const opponent = uid === g.creator_id ? nameOf(joinerId) : nameOf(g.creator_id);
      const res = { game: g.id, side, outcome: result, opponent, vsBot: joinerId == null, pot, rake, serverSeed: g.server_seed, serverSeedHash: g.server_seed_hash, creatorSeed: g.creator_seed, joinerSeed };
      db.prepare("INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status) VALUES (?, 'coinflip', ?, ?, ?, ?, ?, 'settled')")
        .run(uid, g.amount, won ? payout : 0, fair.getActiveSeed(db, uid).id, g.id, JSON.stringify(res));
      if (won) ledger.post(db, uid, 'win', payout, `coinflip:${g.id}`);
    }
  }

  function join(userId, id) {
    tx(db, () => {
      const g = get(id);
      if (!g || g.status !== 'open') throw new AppError(g?.status === 'done' ? 'Someone else joined this coinflip first' : 'That coinflip is no longer open', g ? 409 : 404);
      if (g.creator_id === userId) throw new AppError('You can\'t join your own coinflip. Call the bot instead.');
      assertCanPlay(db, userId);
      ledger.post(db, userId, 'bet', -g.amount, `coinflip:${g.id}`);
      decide(g, userId);
    });
    feed.changed();
    return { game: view(get(id), userId), balance: ledger.balance(db, userId) };
  }

  function callBot(userId, id) {
    tx(db, () => {
      const g = get(id);
      if (!g || g.creator_id !== userId) throw new AppError('Coinflip not found', 404);
      if (g.status !== 'open') throw new AppError('That coinflip is no longer open', 409);
      const waited = (now() - g.created_at) / 1000;
      if (waited < cfg.botAfterSeconds) throw new AppError(`You can call the bot after ${Math.ceil(cfg.botAfterSeconds - waited)} more seconds`);
      decide(g, null);
    });
    feed.changed();
    return { game: view(get(id), userId), balance: ledger.balance(db, userId) };
  }

  function cancel(userId, id) {
    tx(db, () => {
      const g = get(id);
      if (!g || g.creator_id !== userId) throw new AppError('Coinflip not found', 404);
      if (g.status !== 'open') throw new AppError('That coinflip is no longer open', 409);
      db.prepare("UPDATE coinflip_games SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'open'").run(now(), g.id);
      ledger.post(db, userId, 'bet_refund', g.amount, `coinflip:${g.id}`);
    });
    feed.changed();
    return { balance: ledger.balance(db, userId) };
  }

  function view(g, userId) {
    const done = g.status === 'done';
    const joinerSide = g.creator_side === 'heads' ? 'tails' : 'heads';
    return {
      id: g.id, amount: g.amount, pot: 2 * g.amount, status: g.status, createdAt: g.created_at, finishedAt: g.finished_at,
      hash: g.server_seed_hash, creatorSeed: g.creator_seed,
      creator: { name: nameOf(g.creator_id), level: levelOf(g.creator_id), side: g.creator_side, mine: g.creator_id === userId },
      joiner: done ? { name: nameOf(g.joiner_id), level: levelOf(g.joiner_id), side: joinerSide, bot: !!g.joiner_bot, mine: g.joiner_id != null && g.joiner_id === userId } : null,
      ...(done ? { result: g.result, payout: g.payout, rake: g.rake, winnerSide: g.result, serverSeed: g.server_seed, joinerSeed: g.joiner_seed } : {}),
    };
  }

  function state(userId = null) {
    const open = db.prepare("SELECT * FROM coinflip_games WHERE status = 'open' ORDER BY amount DESC, id LIMIT 100").all();
    const recent = db.prepare("SELECT * FROM coinflip_games WHERE status = 'done' ORDER BY finished_at DESC, id DESC LIMIT 20").all();
    const mine = userId == null ? [] : db.prepare("SELECT * FROM coinflip_games WHERE status = 'done' AND (creator_id = ? OR joiner_id = ?) ORDER BY finished_at DESC, id DESC LIMIT 10").all(userId, userId);
    const sum = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS total FROM coinflip_games WHERE status = 'open'").get();
    return {
      version: feed.version, serverTime: now(), houseCut: config.pvp.houseCut, botAfterSeconds: cfg.botAfterSeconds, flipSeconds: cfg.flipSeconds,
      open: open.map((g) => view(g, userId)), recent: recent.map((g) => view(g, userId)), mine: mine.map((g) => view(g, userId)),
      totals: { open: sum.n, value: 2 * sum.total },
    };
  }

  return { create, join, callBot, cancel, state, waitForChange: feed.wait, get version() { return feed.version; } };
}

module.exports = { createCoinflip, flip, SIDES };
