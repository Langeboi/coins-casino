// Daily and weekly wager races. Everyone's settled bets in the period are ranked (blackjack weighted down, see
// config.races.weight) and when the period ends the top places get config.races.<period>.prizes.
//
// Periods are UTC: daily ends at 00:00, weekly on Monday 00:00. Nothing is stored while a race runs: the leaderboard
// is read from the bets table, so new games count automatically. Settling inserts race_results (one row per race,
// PRIMARY KEY) inside the payout transaction, so a race is paid exactly once even if two ticks race each other.
// Races that ended before this feature was first started are never paid (app_meta races_since).
const config = require('./config');
const vip = require('./vip');
const rewards = require('./rewards');
const { tx } = require('./db');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS race_results (
  race TEXT PRIMARY KEY, -- daily:2026-12-12 | weekly:2026-12-07
  settled_at INTEGER NOT NULL,
  winners TEXT NOT NULL -- JSON [{ place, userId, name, wagered, prize }]
);
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const DAY = rewards.DAY;
const PERIODS = ['daily', 'weekly'];

function bounds(period, t) {
  if (period === 'daily') { const s = rewards.dayStart(t); return { start: s, end: s + DAY }; }
  const s = vip.weekStart(t);
  return { start: s, end: s + 7 * DAY };
}
const keyOf = (period, start) => `${period}:${new Date(start).toISOString().slice(0, 10)}`;
function parseKey(key) {
  const m = /^(daily|weekly):(\d{4}-\d{2}-\d{2})$/.exec(String(key));
  if (!m) throw new AppError('Unknown race', 404);
  const start = Date.parse(`${m[2]}T00:00:00Z`);
  return { period: m[1], ...bounds(m[1], start) };
}

function createRaces(db, chat, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA);
  const since = (() => {
    const row = db.prepare("SELECT value FROM app_meta WHERE key = 'races_since'").get();
    if (row) return Number(row.value);
    const t = now();
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('races_since', ?) ON CONFLICT (key) DO NOTHING").run(String(t));
    return t;
  })();
  let timer = null;

  function weightExpr() {
    const cases = Object.entries(config.races.weight || {}).map(([g, x]) => `WHEN '${g.replace(/[^a-z0-9_]/g, '')}' THEN ${Number(x)}`).join(' ');
    return cases ? `b.amount * (CASE b.game ${cases} ELSE 1 END)` : 'b.amount';
  }

  // Ranked wagering for a period. Admin accounts are left out (they are the house), and so are stress-test bots.
  function standings(start, end, limit = 10) {
    return db.prepare(`SELECT b.user_id, CAST(SUM(${weightExpr()}) AS INTEGER) AS wagered, u.first_name, u.last_name
      FROM bets b JOIN users u ON u.id = b.user_id
      WHERE b.status = 'settled' AND b.created_at >= ? AND b.created_at < ? AND u.is_admin = 0 AND u.is_bot = 0
      GROUP BY b.user_id, u.first_name, u.last_name ORDER BY wagered DESC, MIN(b.id) ASC LIMIT ?`).all(rewards.sqlTime(start), rewards.sqlTime(end), limit);
  }

  function settle(key) {
    const { period, start, end } = parseKey(key);
    if (now() < end) throw new AppError('That race is still running', 409);
    if (end <= since) return null;
    if (db.prepare('SELECT 1 FROM race_results WHERE race = ?').get(key)) return null;
    const cfg = config.races[period];
    const prizes = cfg.prizes || [];
    const rows = standings(start, end, prizes.length).filter((r) => r.wagered >= (cfg.minWager || 0) && r.wagered > 0);
    const winners = rows.map((r, i) => ({ place: i + 1, userId: r.user_id, name: rewards.displayName(r), wagered: r.wagered, prize: prizes[i] || 0 }));
    const paid = tx(db, () => {
      const ins = db.prepare('INSERT OR IGNORE INTO race_results (race, settled_at, winners) VALUES (?, ?, ?)').run(key, now(), JSON.stringify(winners));
      if (!ins.changes) return false;
      for (const w of winners) {
        if (w.prize > 0) rewards.grant(db, w.userId, { source: 'race', amount: w.prize, ref: `${key}:${w.place}`, mode: config.races.mode });
        rewards.recordClaim(db, w.userId, { kind: 'race', period: key, amount: w.prize, detail: { place: w.place, wagered: w.wagered }, now: now() });
      }
      return true;
    });
    if (!paid) return null;
    if (winners.length) {
      const top = winners.slice(0, 3).map((w) => `${w.place}. ${w.name} (${rewards.fmt(w.prize)})`).join(', ');
      try { chat.postAs({ kind: 'system', name: 'Races', text: `${period === 'daily' ? 'Daily' : 'Weekly'} race finished! ${top}` }); } catch (e) { console.error('race announce failed', e); }
    }
    return { key, winners };
  }

  // Settles every finished race that hasn't been paid: the last few days and weeks, in case the server was down.
  function tick(t = now()) {
    const out = [];
    for (let i = 1; i <= 7; i++) {
      const k = keyOf('daily', bounds('daily', t - i * DAY).start);
      try { const r = settle(k); if (r) out.push(r); } catch (e) { if (!(e instanceof AppError)) throw e; }
    }
    for (let i = 1; i <= 4; i++) {
      const k = keyOf('weekly', bounds('weekly', t - i * 7 * DAY).start);
      try { const r = settle(k); if (r) out.push(r); } catch (e) { if (!(e instanceof AppError)) throw e; }
    }
    return out;
  }

  // Public view: both running races with their top 10, your own place, and the last winners.
  function state(userId = null) {
    const t = now();
    const out = { enabled: config.races.enabled, now: t };
    for (const period of PERIODS) {
      const { start, end } = bounds(period, t);
      const cfg = config.races[period];
      const top = standings(start, end, Math.max(10, cfg.prizes.length));
      let me = null;
      if (userId && !Object.values(db.prepare('SELECT is_admin, is_bot FROM users WHERE id = ?').get(userId) || { x: 1 }).some(Boolean)) { // admins are the house: not ranked
        const i = top.findIndex((r) => r.user_id === userId);
        const wagered = i >= 0 ? top[i].wagered : rewards.weightedWager(db, userId, start, end);
        const place = i >= 0 ? i + 1 : wagered > 0
          ? 1 + db.prepare(`SELECT COUNT(*) AS n FROM (SELECT b.user_id, SUM(${weightExpr()}) AS w FROM bets b JOIN users u ON u.id = b.user_id
              WHERE b.status = 'settled' AND b.created_at >= ? AND b.created_at < ? AND u.is_admin = 0 AND u.is_bot = 0 GROUP BY b.user_id) WHERE w > ?`)
            .get(rewards.sqlTime(start), rewards.sqlTime(end), wagered).n
          : null;
        me = { place, wagered, prize: place ? cfg.prizes[place - 1] || 0 : 0, qualifies: wagered >= cfg.minWager };
      }
      const prevKey = keyOf(period, bounds(period, start - 1).start);
      const prev = db.prepare('SELECT winners FROM race_results WHERE race = ?').get(prevKey);
      out[period] = {
        key: keyOf(period, start), startsAt: start, endsAt: end, prizes: cfg.prizes, minWager: cfg.minWager,
        pool: cfg.prizes.reduce((a, b) => a + b, 0),
        leaderboard: top.map((r, i) => ({ place: i + 1, name: rewards.displayName(r), wagered: r.wagered, prize: cfg.prizes[i] || 0, you: r.user_id === userId })),
        me,
        previous: prev ? { key: prevKey, winners: JSON.parse(prev.winners).map(({ userId: _u, ...w }) => w) } : null,
      };
    }
    return out;
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { if (config.races.enabled) { try { tick(); } catch (e) { console.error('race tick failed', e); } } }, 30_000);
    timer.unref?.();
    setTimeout(() => { try { if (config.races.enabled) tick(); } catch (e) { console.error('race tick failed', e); } }, 2000).unref?.();
  }
  function stop() { clearInterval(timer); timer = null; }

  return { state, settle, tick, start, stop, standings };
}

module.exports = { createRaces, bounds, keyOf };
