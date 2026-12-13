// Chat rain: a pot of Coins split evenly between the players who join it while it is open.
//
// - The house starts a rain every config.rain.everyMinutes with config.rain.potCoins. An admin can start one too.
// - Players can start a rain, or add to the open one, from their own balance (same rules as tipping: KYC, level,
//   no active bonus, daily cap). Their Coins leave with a 'rain_sent' ledger row.
// - Joining needs: logged in, not muted / on a break, level >= minLevel, real wagering in the last 24 hours, a chat
//   message in the last hour, and only one account per IP (the alt-account guard in rewards.js). A player can't
//   join a rain they put Coins into.
// - When the rain closes, the pot is split evenly (leftover cents go one each to the first to join). The house part
//   is paid as a reward (config.rain.mode, cash by default = counts as a deposit for the 3x rule); the player-funded
//   part is paid as 'rain_received', which also counts as a deposit, the same as a received tip.
// - Nobody joined: player money goes back ('rain_refund'), the house pot is simply not paid.
//
// Driven by tick(), which start() calls every second; tests call tick(now) themselves.
const config = require('./config');
const ledger = require('./ledger');
const bonus = require('./bonus');
const turnover = require('./turnover');
const limits = require('./limits');
const rewards = require('./rewards');
const { tx } = require('./db');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rains (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL, -- house | player | admin
  started_by INTEGER REFERENCES users(id),
  house_pot INTEGER NOT NULL DEFAULT 0,
  player_pot INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open', -- open | paid | empty
  opens_at INTEGER NOT NULL,
  closes_at INTEGER NOT NULL,
  winners INTEGER NOT NULL DEFAULT 0,
  share INTEGER NOT NULL DEFAULT 0,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS rains_status ON rains(status, closes_at);
CREATE TABLE IF NOT EXISTS rain_contributions (
  id INTEGER PRIMARY KEY,
  rain_id INTEGER NOT NULL REFERENCES rains(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rain_contrib_user ON rain_contributions(user_id, created_at);
CREATE TABLE IF NOT EXISTS rain_entries (
  rain_id INTEGER NOT NULL REFERENCES rains(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  ip TEXT,
  amount INTEGER NOT NULL DEFAULT 0, -- what they were paid
  created_at INTEGER NOT NULL,
  PRIMARY KEY (rain_id, user_id)
);
`;

const fmt = rewards.fmt;

function createRain(db, chat, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA);
  const c = () => config.rain;
  // Rain lives in the chat, so it's off while the chat is ("Forecast shows sunny days").
  const sunny = () => !config.chat.enabled;
  const assertRainy = () => { if (sunny()) throw new AppError('The forecast shows sunny days: rain is off for now', 403); };
  let timer = null;

  const openRain = () => db.prepare("SELECT * FROM rains WHERE status = 'open' ORDER BY id LIMIT 1").get();
  const lastHouse = () => db.prepare("SELECT opens_at FROM rains WHERE kind = 'house' ORDER BY id DESC LIMIT 1").get();
  let firstStart = now(); // no house rain yet: the first one comes one interval after the server starts
  const nextHouseAt = () => (lastHouse()?.opens_at ?? firstStart) + c().everyMinutes * 60_000;
  const announce = (text) => { try { chat.postAs({ kind: 'system', name: 'Rain', text }); } catch (e) { console.error('rain announce failed', e); } };

  function open(kind, { pot = 0, startedBy = null, t = now() } = {}) {
    const id = Number(db.prepare('INSERT INTO rains (kind, started_by, house_pot, opens_at, closes_at) VALUES (?, ?, ?, ?, ?)')
      .run(kind, startedBy, pot, t, t + c().joinSeconds * 1000).lastInsertRowid);
    return db.prepare('SELECT * FROM rains WHERE id = ?').get(id);
  }

  // Pays out a closed rain. Runs once: the status update is conditional.
  function settle(r) {
    const out = tx(db, () => {
      const entries = db.prepare('SELECT user_id FROM rain_entries WHERE rain_id = ? ORDER BY created_at, user_id').all(r.id)
        .filter((e) => !limits.activeExclusion(db, e.user_id, now()));
      const pot = r.house_pot + r.player_pot;
      if (!entries.length || pot <= 0) {
        if (!db.prepare("UPDATE rains SET status = 'empty', paid_at = ? WHERE id = ? AND status = 'open'").run(now(), r.id).changes) return null;
        for (const x of db.prepare('SELECT user_id, SUM(amount) AS amount FROM rain_contributions WHERE rain_id = ? GROUP BY user_id').all(r.id)) {
          ledger.post(db, x.user_id, 'rain_refund', x.amount, `rain:${r.id}`);
        }
        return { winners: 0, pot };
      }
      const share = Math.floor(pot / entries.length);
      let extra = pot - share * entries.length; // leftover cents: one each to the first to join
      if (!db.prepare("UPDATE rains SET status = 'paid', paid_at = ?, winners = ?, share = ? WHERE id = ? AND status = 'open'")
        .run(now(), entries.length, share, r.id).changes) return null;
      let playerLeft = r.player_pot;
      for (const e of entries) {
        const amount = share + (extra-- > 0 ? 1 : 0);
        if (amount <= 0) continue;
        const fromPlayers = Math.min(amount, playerLeft);
        playerLeft -= fromPlayers;
        const fromHouse = amount - fromPlayers;
        if (fromPlayers > 0) {
          const before = ledger.balance(db, e.user_id);
          ledger.post(db, e.user_id, 'rain_received', fromPlayers, `rain:${r.id}`);
          turnover.onDeposit(db, e.user_id, fromPlayers, before);
        }
        if (fromHouse > 0) rewards.grant(db, e.user_id, { source: 'rain', amount: fromHouse, ref: r.id, mode: c().mode });
        db.prepare('UPDATE rain_entries SET amount = ? WHERE rain_id = ? AND user_id = ?').run(amount, r.id, e.user_id);
      }
      return { winners: entries.length, pot, share };
    });
    if (!out) return null;
    if (out.winners) announce(`Rain over: ${fmt(out.pot)} Coins split between ${out.winners} player${out.winners === 1 ? '' : 's'} (${fmt(out.share)} each)`);
    else if (r.player_pot) announce('Nobody caught the rain. Coins were returned to the players who added them.');
    chat.touch();
    return out;
  }

  // Opens a house rain when it's due and settles a rain whose window has closed.
  function tick(t = now()) {
    const r = openRain();
    if (r && t >= r.closes_at) return settle(r);
    if (!r && !sunny() && c().enabled && c().potCoins > 0 && t >= nextHouseAt()) {
      const nr = open('house', { pot: c().potCoins, t });
      announce(`It's raining! ${fmt(nr.house_pot)} Coins will be split between everyone who joins in the next ${c().joinSeconds} seconds.`);
    }
    return null;
  }

  function join(user, ip) {
    assertRainy();
    const r = openRain();
    if (!r || now() >= r.closes_at) throw new AppError('No rain right now. Watch the chat!', 404);
    if (chat.mutedUntil(user.id)) throw new AppError("You can't join while muted in chat", 403);
    if (db.prepare('SELECT 1 FROM rain_entries WHERE rain_id = ? AND user_id = ?').get(r.id, user.id)) throw new AppError("You've already joined this rain", 409);
    if (db.prepare('SELECT 1 FROM rain_contributions WHERE rain_id = ? AND user_id = ?').get(r.id, user.id)) throw new AppError("You can't catch a rain you added Coins to", 403);
    rewards.assertEligible(db, user.id, { minLevel: c().minLevel, requireKyc: c().requireKyc, minWager: c().minWager24h, what: 'join the rain', now: now() });
    if (c().chattedWithinMinutes > 0) {
      const said = db.prepare("SELECT 1 FROM chat_messages WHERE user_id = ? AND kind = 'user' AND created_at > ?").get(user.id, now() - c().chattedWithinMinutes * 60_000);
      if (!said) throw new AppError(`Say something in chat first: only players who chatted in the last ${c().chattedWithinMinutes} minutes can join`, 403);
    }
    const out = tx(db, () => {
      rewards.assertNoAltClaim(db, user.id, 'rain', r.id, ip);
      const n = db.prepare('SELECT COUNT(*) AS n FROM rain_entries WHERE rain_id = ?').get(r.id).n;
      if (n >= c().maxEntries) throw new AppError('This rain is full', 409);
      db.prepare('INSERT INTO rain_entries (rain_id, user_id, ip, created_at) VALUES (?, ?, ?, ?)').run(r.id, user.id, ip, now());
      rewards.recordClaim(db, user.id, { kind: 'rain', period: r.id, ip, now: now() });
      return { rainId: r.id, entries: n + 1 };
    });
    chat.touch();
    return out;
  }

  // A player starts a rain or adds to the open one from their own (withdrawable) balance.
  function contribute(user, body = {}) {
    assertRainy();
    const p = c().player;
    if (!p.enabled) throw new AppError('Player rains are turned off', 403);
    const amount = Math.round(Number(body.amount) * 100);
    if (!Number.isSafeInteger(amount) || amount < p.minCoins) throw new AppError(`The smallest rain is ${fmt(p.minCoins)} Coins`);
    if (amount > p.maxCoins) throw new AppError(`The largest rain is ${fmt(p.maxCoins)} Coins`);
    if (chat.mutedUntil(user.id)) throw new AppError("You can't make it rain while muted", 403);
    rewards.assertEligible(db, user.id, { minLevel: p.minLevel, requireKyc: p.requireKyc, what: 'make it rain', now: now() });
    const out = tx(db, () => {
      if (bonus.active(db, user.id)) throw new AppError("Bonus Coins can't go into a rain. Finish the wagering or forfeit your bonus first.", 403);
      const day = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM rain_contributions WHERE user_id = ? AND created_at > ?').get(user.id, now() - rewards.DAY).s;
      const tipped = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM tips WHERE from_user = ? AND created_at > ?').get(user.id, now() - rewards.DAY)?.s || 0;
      if (day + amount > p.dailyMaxCoins) throw new AppError(`You can add up to ${fmt(p.dailyMaxCoins)} Coins to rains a day. ${fmt(Math.max(0, p.dailyMaxCoins - day))} left today.`);
      if (tipped + day + amount > Math.max(p.dailyMaxCoins, config.tips.dailyMaxCoins)) throw new AppError('You have given away a lot of Coins today. Try again tomorrow.');
      let r = openRain();
      const started = !r || now() >= r.closes_at;
      if (started) {
        if (r) throw new AppError('A rain is just finishing. Try again in a second.', 409);
        r = open('player', { startedBy: user.id, t: now() });
      }
      db.prepare('INSERT INTO rain_contributions (rain_id, user_id, amount, created_at) VALUES (?, ?, ?, ?)').run(r.id, user.id, amount, now());
      db.prepare('UPDATE rains SET player_pot = player_pot + ? WHERE id = ?').run(amount, r.id);
      // Someone who joined and then adds Coins drops out of it, so a rain can't be used to move money to yourself.
      db.prepare('DELETE FROM rain_entries WHERE rain_id = ? AND user_id = ?').run(r.id, user.id);
      const balance = ledger.post(db, user.id, 'rain_sent', -amount, `rain:${r.id}`);
      return { rainId: r.id, started, amount, balance, pot: r.house_pot + r.player_pot + amount };
    });
    const name = rewards.displayName(user);
    announce(out.started
      ? `${name} made it rain ${fmt(amount)} Coins! Join in the next ${c().joinSeconds} seconds.`
      : `${name} added ${fmt(amount)} Coins to the rain. Pot: ${fmt(out.pot)} Coins`);
    return out;
  }

  // Admin: start a house rain now (with its own pot, or the configured one).
  function adminStart(adminId, coins) {
    assertRainy();
    if (openRain()) throw new AppError('A rain is already running', 409);
    const pot = coins === undefined || coins === null || coins === '' ? c().potCoins : Math.round(Number(coins) * 100);
    if (!Number.isSafeInteger(pot) || pot <= 0 || pot > 120_000_00) throw new AppError('Pot: 0.01-120,000 Coins');
    const r = open('admin', { pot, startedBy: adminId });
    announce(`It's raining! ${fmt(pot)} Coins will be split between everyone who joins in the next ${c().joinSeconds} seconds.`);
    return { id: r.id, pot };
  }

  // What the chat panel shows. Public; `userId` marks whether you've joined.
  function state(userId = null) {
    const r = openRain();
    const cfg = c();
    const base = { enabled: cfg.enabled && !sunny(), sunny: sunny(), nextAt: cfg.enabled && !sunny() && cfg.potCoins > 0 ? nextHouseAt() : null, player: { enabled: cfg.player.enabled && !sunny(), minCoins: cfg.player.minCoins } };
    if (!r) return { ...base, open: null };
    const entries = db.prepare('SELECT COUNT(*) AS n FROM rain_entries WHERE rain_id = ?').get(r.id).n;
    return {
      ...base,
      open: {
        id: r.id, kind: r.kind, pot: r.house_pot + r.player_pot, closesAt: r.closes_at, entries, now: now(),
        joined: userId ? !!db.prepare('SELECT 1 FROM rain_entries WHERE rain_id = ? AND user_id = ?').get(r.id, userId) : false,
      },
    };
  }

  function recent(limit = 20) {
    return db.prepare(`SELECT r.id, r.kind, r.house_pot, r.player_pot, r.status, r.opens_at, r.winners, r.share, u.email AS started_by
      FROM rains r LEFT JOIN users u ON u.id = r.started_by ORDER BY r.id DESC LIMIT ?`).all(limit);
  }

  function start() {
    if (timer) return;
    firstStart = now();
    timer = setInterval(() => { try { tick(); } catch (e) { console.error('rain tick failed', e); } }, 1000);
    timer.unref?.();
  }
  function stop() { clearInterval(timer); timer = null; }

  return { tick, join, contribute, adminStart, state, recent, start, stop };
}

module.exports = { createRain };
