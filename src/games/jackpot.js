// PvP jackpot. Players put Coins into one shared pot; every 0.01 Coin is a ticket, so your chance of winning
// is your share of the pot. The round waits until config.jackpot.minPlayers (5) different players are in,
// then counts down config.jackpot.roundSeconds (60) while more can join. If that many haven't joined
// fallbackSeconds (5 min) after the first entry, the pot draws by itself as long as 2+ players are in (a lone
// player keeps waiting; a second player then starts a short lateSeconds countdown). At the draw one ticket is
// drawn and its owner wins the pot minus the house cut (config.pvp.houseCut, 5%). The wheel then spins in the
// browser, the winner is shown, and the next round opens.
//
// While nobody else has joined, the lone player can take their Coins back.
//
// Provably fair: each round has its own server seed, hashed publicly from the moment the round opens. At the
// draw, the entries themselves become the client seed, so the site can't know the result while people join:
//   entriesHash = SHA-256 of "<entryId>:<userId>:<amount>:<clientSeed>" for every entry in order, joined by "|"
//   f = first float of HMAC-SHA256(serverSeed, "<entriesHash>:<roundId>:0")
//   winning ticket = floor(f x pot in cents); entries own consecutive ticket ranges in the order they came in.
const crypto = require('node:crypto');
const config = require('../config');
const ledger = require('../ledger');
const fair = require('../fair');
const vip = require('../vip');
const { tx } = require('../db');
const { AppError } = require('../errors');
const { parseAmount } = require('./common');
const { displayName, assertCanPlay, countWager, rakeOf, changeFeed } = require('./pvp');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jackpot_rounds (
  id INTEGER PRIMARY KEY,
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting', -- waiting (fewer than minPlayers) | countdown | drawn
  ends_at INTEGER,                        -- epoch ms, set when the countdown starts
  drawn_at INTEGER,
  entries_hash TEXT,
  total INTEGER NOT NULL DEFAULT 0,       -- pot in cents
  winning_ticket INTEGER,
  winner_id INTEGER,
  payout INTEGER,
  rake INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jackpot_entries (
  id INTEGER PRIMARY KEY,
  round_id INTEGER NOT NULL REFERENCES jackpot_rounds(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  client_seed TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jackpot_entries_round ON jackpot_entries(round_id, id);
`;

const entriesHash = (entries) => fair.sha256(entries.map((e) => `${e.id}:${e.user_id}:${e.amount}:${e.client_seed}`).join('|'));
// Index of the entry holding the winning ticket.
function draw(serverSeed, roundId, entries) {
  const total = entries.reduce((s, e) => s + e.amount, 0);
  const hash = entriesHash(entries);
  const ticket = Math.floor(fair.take(serverSeed, hash, roundId, 1)[0] * total);
  let acc = 0;
  for (let i = 0; i < entries.length; i++) {
    acc += entries[i].amount;
    if (ticket < acc) return { index: i, ticket, total, hash };
  }
  throw new Error('jackpot draw out of range');
}

function createJackpot(db, { now = Date.now, chat = null } = {}) {
  db.exec(SCHEMA);
  const cfg = config.jackpot;
  const feed = changeFeed('jackpot');
  const current = () => db.prepare('SELECT * FROM jackpot_rounds ORDER BY id DESC LIMIT 1').get();
  const entriesOf = (roundId) => db.prepare('SELECT * FROM jackpot_entries WHERE round_id = ? ORDER BY id').all(roundId);
  const playersIn = (roundId) => db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM jackpot_entries WHERE round_id = ?').get(roundId).n;
  const afterDrawMs = () => (cfg.spinSeconds + cfg.showSeconds) * 1000;
  // When a waiting round draws by itself: fallbackSeconds after its first entry (null while it's empty).
  const deadlineOf = (roundId) => {
    const first = db.prepare('SELECT MIN(created_at) AS t FROM jackpot_entries WHERE round_id = ?').get(roundId).t;
    return first == null ? null : first + cfg.fallbackSeconds * 1000;
  };
  const fallbackDue = (r) => r.status === 'waiting' && playersIn(r.id) >= 2 && now() >= deadlineOf(r.id);

  function newRound() {
    const seed = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO jackpot_rounds (server_seed, server_seed_hash, created_at) VALUES (?, ?, ?)').run(seed, fair.sha256(seed), now());
    feed.changed();
  }

  function settle(r) {
    let announce = null;
    tx(db, () => {
      const entries = entriesOf(r.id);
      const d = draw(r.server_seed, r.id, entries);
      const winnerId = entries[d.index].user_id;
      const rake = rakeOf(d.total);
      const payout = d.total - rake;
      const t = now();
      db.prepare("UPDATE jackpot_rounds SET status = 'drawn', drawn_at = ?, entries_hash = ?, total = ?, winning_ticket = ?, winner_id = ?, payout = ?, rake = ? WHERE id = ? AND status != 'drawn'")
        .run(t, d.hash, d.total, d.ticket, winnerId, payout, rake, r.id);
      // One bet row per player with everything they put in this round.
      const stakes = new Map();
      for (const e of entries) stakes.set(e.user_id, (stakes.get(e.user_id) || 0) + e.amount);
      for (const [uid, amount] of stakes) {
        countWager(db, uid, amount, 'jackpot');
        const won = uid === winnerId;
        const res = { round: r.id, pot: d.total, chance: amount / d.total, players: stakes.size, winningTicket: d.ticket, winner: won, rake,
          serverSeed: r.server_seed, serverSeedHash: r.server_seed_hash, entriesHash: d.hash };
        db.prepare("INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status) VALUES (?, 'jackpot', ?, ?, ?, ?, ?, 'settled')")
          .run(uid, amount, won ? payout : 0, fair.getActiveSeed(db, uid).id, r.id, JSON.stringify(res));
        if (won) ledger.post(db, uid, 'win', payout, `jackpot:${r.id}`);
      }
      if (chat && payout >= cfg.announceMinCoins) {
        const u = db.prepare('SELECT first_name, last_name, is_bot FROM users WHERE id = ?').get(winnerId);
        if (!u.is_bot) announce = `${displayName(u.first_name, u.last_name)} won the jackpot: ${(payout / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Coins with a ${(100 * stakes.get(winnerId) / d.total).toFixed(1)}% chance`;
      }
    });
    feed.changed();
    // Announced once the wheel has stopped, so chat doesn't spoil the spin.
    if (announce) setTimeout(() => { try { chat.postAs({ kind: 'system', name: 'Jackpot', text: announce }); } catch (e) { console.error('jackpot announce failed', e); } }, cfg.spinSeconds * 1000).unref?.();
  }

  // Advances the round. Safe to call as often as you like.
  // One transaction, so the state it reads can't change under it, even if two servers tick at once (e.g. a
  // standby that just took over while a request on the old leader was still finishing).
  function tick() { return tx(db, tickOnce); }
  function tickOnce() {
    const r = current();
    if (!r) return newRound();
    if (r.status === 'countdown' && now() >= r.ends_at) return settle(r);
    if (fallbackDue(r)) return settle(r);
    if (r.status === 'drawn' && now() >= r.drawn_at + afterDrawMs()) return newRound();
  }

  function enter(userId, body) {
    const amount = parseAmount(body.amount);
    tx(db, () => {
      const r = current();
      if (!r || r.status === 'drawn' || (r.status === 'countdown' && now() >= r.ends_at) || fallbackDue(r)) throw new AppError('This round is closed, wait for the next one');
      assertCanPlay(db, userId);
      const mine = db.prepare('SELECT COUNT(*) AS n FROM jackpot_entries WHERE round_id = ? AND user_id = ?').get(r.id, userId).n;
      if (mine >= cfg.maxEntriesPerPlayer) throw new AppError(`You can add to the pot ${cfg.maxEntriesPerPlayer} times per round`);
      if (!mine && playersIn(r.id) >= cfg.maxPlayers) throw new AppError('This round is full, wait for the next one');
      if (r.total + amount > config.MAX_AMOUNT) throw new AppError('The pot is full for this round');
      const id = Number(db.prepare('INSERT INTO jackpot_entries (round_id, user_id, amount, client_seed, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(r.id, userId, amount, fair.getActiveSeed(db, userId).client_seed, now()).lastInsertRowid);
      ledger.post(db, userId, 'bet', -amount, `jackpot:${r.id}:${id}`);
      db.prepare('UPDATE jackpot_rounds SET total = total + ? WHERE id = ?').run(amount, r.id);
      if (r.status === 'waiting') {
        const players = playersIn(r.id);
        const late = players >= 2 && now() >= deadlineOf(r.id); // the 5 minutes ran out while one player waited
        if (players >= cfg.minPlayers || late) {
          db.prepare("UPDATE jackpot_rounds SET status = 'countdown', ends_at = ? WHERE id = ?").run(now() + (late ? cfg.lateSeconds : cfg.roundSeconds) * 1000, r.id);
        }
      }
    });
    feed.changed();
    return { ...state(userId), balance: ledger.balance(db, userId) };
  }

  // Only while you are the only player in the round.
  function leave(userId) {
    tx(db, () => {
      const r = current();
      if (!r || r.status !== 'waiting' || playersIn(r.id) > 1) throw new AppError('Other players have joined: entries can only be taken back while nobody else is in');
      const mine = db.prepare('SELECT * FROM jackpot_entries WHERE round_id = ? AND user_id = ?').all(r.id, userId);
      if (!mine.length) throw new AppError('You have nothing in this round');
      const sum = mine.reduce((s, e) => s + e.amount, 0);
      db.prepare('DELETE FROM jackpot_entries WHERE round_id = ? AND user_id = ?').run(r.id, userId);
      db.prepare('UPDATE jackpot_rounds SET total = total - ? WHERE id = ?').run(sum, r.id);
      ledger.post(db, userId, 'bet_refund', sum, `jackpot:${r.id}`);
    });
    feed.changed();
    return { ...state(userId), balance: ledger.balance(db, userId) };
  }

  const COLORS = ['#e2c27a', '#7ea6ee', '#5cc995', '#e07a88', '#a991e8', '#62c6c0', '#e39a66', '#d68fc2', '#aeb4bf', '#a3c46a', '#8592e6', '#6fb9de']; // muted Graphite tones, matches public/pvp.js
  function roundView(r, userId) {
    const entries = db.prepare(`SELECT e.*, u.first_name, u.last_name FROM jackpot_entries e JOIN users u ON u.id = e.user_id WHERE e.round_id = ? ORDER BY e.id`).all(r.id);
    const players = new Map();
    let from = 0;
    const tickets = [];
    for (const e of entries) {
      if (!players.has(e.user_id)) {
        players.set(e.user_id, { name: displayName(e.first_name, e.last_name), level: vip.level(db, e.user_id).level, amount: 0, entries: 0, mine: e.user_id === userId, color: COLORS[players.size % COLORS.length], _id: e.user_id });
      }
      const p = players.get(e.user_id);
      p.amount += e.amount;
      p.entries++;
      tickets.push({ player: [...players.keys()].indexOf(e.user_id), from, to: from + e.amount - 1 });
      from += e.amount;
    }
    const list = [...players.values()];
    const total = from;
    const out = {
      id: r.id, status: r.status, hash: r.server_seed_hash, endsAt: r.ends_at, total,
      deadline: r.status === 'waiting' ? deadlineOf(r.id) : null,
      players: list.map(({ _id, ...p }) => ({ ...p, chance: total ? p.amount / total : 0 })),
      tickets,
    };
    if (r.status === 'drawn') {
      const w = list.findIndex((p) => p._id === r.winner_id);
      Object.assign(out, { drawnAt: r.drawn_at, winner: w, winningTicket: r.winning_ticket, payout: r.payout, rake: r.rake, serverSeed: r.server_seed, entriesHash: r.entries_hash });
    }
    return out;
  }

  function state(userId = null) {
    const r = current();
    const history = db.prepare(`SELECT r.id, r.total, r.payout, r.winning_ticket, u.first_name, u.last_name,
        (SELECT SUM(amount) FROM jackpot_entries e WHERE e.round_id = r.id AND e.user_id = r.winner_id) AS stake
      FROM jackpot_rounds r JOIN users u ON u.id = r.winner_id WHERE r.status = 'drawn' ORDER BY r.id DESC LIMIT 10`).all()
      .map((h) => ({ id: h.id, pot: h.total, payout: h.payout, name: displayName(h.first_name, h.last_name), chance: h.stake / h.total }));
    return {
      version: feed.version, serverTime: now(), houseCut: config.pvp.houseCut,
      roundSeconds: cfg.roundSeconds, lateSeconds: cfg.lateSeconds, minPlayers: cfg.minPlayers, fallbackSeconds: cfg.fallbackSeconds, spinSeconds: cfg.spinSeconds, showSeconds: cfg.showSeconds,
      maxEntriesPerPlayer: cfg.maxEntriesPerPlayer,
      round: r ? roundView(r, userId) : null,
      history,
    };
  }

  function nextEventAt() {
    const r = current();
    if (!r) return now();
    if (r.status === 'countdown') return r.ends_at;
    if (r.status === 'drawn') return r.drawn_at + afterDrawMs();
    const d = deadlineOf(r.id);
    return d != null && d > now() ? Math.min(d, now() + 1000) : now() + 1000;
  }

  let timer = null;
  let running = false;
  function loop() {
    try { tick(); } catch (e) { console.error('jackpot tick failed:', e); }
    if (!running) return;
    timer = setTimeout(loop, Math.max(5, Math.min(1000, nextEventAt() - now())));
    timer.unref?.();
  }
  return {
    tick, enter, leave, state, waitForChange: feed.wait,
    get version() { return feed.version; },
    start() { if (!running) { running = true; loop(); } },
    stop() { running = false; clearTimeout(timer); timer = null; },
  };
}

module.exports = { createJackpot, draw, entriesHash };
