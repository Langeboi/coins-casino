// Free rewards: the one place promotions (rain, races, reloads, the daily case, promo codes, achievements) pay out.
//
// grant() pays a reward one of two ways (config.rewards):
//   cash  - a 'reward' ledger row, counted as a deposit for the 3x deposit wagering rule (src/turnover.js), the same
//           as a received tip. Withdrawing it before it is played through costs the early-withdrawal fee.
//   bonus - a row in bonuses with wagerMultiplier x the amount to wager (45x by default), paid with a 'bonus' ledger
//           row. Exactly like a deposit bonus: withdrawals are locked and the bonus max bet applies until it is
//           wagered or forfeited.
//
// Claims of anything that can be claimed for free are recorded in reward_claims, one row per player, kind and period
// (UNIQUE), so double clicks and parallel requests pay once. The alt-account guard refuses a claim when another
// account that has logged in from the same IP address already claimed the same kind and period.
//
// Admin-editable settings: the sections in EDITABLE can be changed on the Admin page. The values are stored in
// reward_settings and copied over config on start and on save, so every module keeps reading config.*.
const config = require('./config');
const ledger = require('./ledger');
const turnover = require('./turnover');
const vip = require('./vip');
const limits = require('./limits');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reward_claims (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL, -- rain | daily_case | reload_daily | reload_weekly | promo | achievement | race
  period TEXT NOT NULL, -- rain id, UTC day, week, promo code id, achievement id...
  ip TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  detail TEXT, -- JSON
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, kind, period)
);
CREATE INDEX IF NOT EXISTS reward_claims_kind ON reward_claims(kind, period);
CREATE TABLE IF NOT EXISTS reward_settings (section TEXT PRIMARY KEY, value TEXT NOT NULL, updated_by INTEGER, updated_at INTEGER);
`;

const DAY = 86_400_000;
const fmt = (cents) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const displayName = (u) => `${u.first_name}${u.last_name ? ` ${u.last_name[0].toUpperCase()}.` : ''}`;
// bets.created_at is SQLite datetime('now'): "YYYY-MM-DD HH:MM:SS" in UTC.
const sqlTime = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const dayStart = (t) => Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate());

function init(db) {
  db.exec(SCHEMA);
  loadSettings(db);
}

// Pays a reward. Must run inside tx(). Returns the new balance.
function grant(db, userId, { source, amount, ref, mode = 'cash', wagerMultiplier = config.promos.defaultWagerMultiplier }) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('reward amount must be positive cents');
  if (mode === 'bonus') {
    const mult = Math.max(1, Math.min(200, Math.round(Number(wagerMultiplier) || 1)));
    db.prepare('INSERT INTO bonuses (user_id, kind, amount, wager_required) VALUES (?, ?, ?, ?)').run(userId, source, amount, amount * mult);
    return ledger.post(db, userId, 'bonus', amount, `${source}:${ref}`);
  }
  const before = ledger.balance(db, userId);
  const after = ledger.post(db, userId, 'reward', amount, `${source}:${ref}`);
  turnover.onDeposit(db, userId, amount, before);
  return after;
}

// Bet stakes since a time, with blackjack weighted down (config.races.weight). Settled bets only.
function weightedWager(db, userId, sinceMs, untilMs = Date.now() + DAY) {
  const w = config.races.weight || {};
  const cases = Object.entries(w).map(([g, x]) => `WHEN '${g.replace(/[^a-z0-9_]/g, '')}' THEN ${Number(x)}`).join(' ');
  const expr = cases ? `amount * (CASE game ${cases} ELSE 1 END)` : 'amount';
  return Math.floor(db.prepare(`SELECT COALESCE(SUM(${expr}), 0) AS s FROM bets WHERE user_id = ? AND status = 'settled' AND created_at >= ? AND created_at < ?`)
    .get(userId, sqlTime(sinceMs), sqlTime(untilMs)).s);
}

// Every account that shares a login IP with this one (including itself). Used by the alt-account guard.
function linkedAccounts(db, userId, ip) {
  const ids = new Set([userId]);
  const rows = db.prepare(`SELECT DISTINCT s2.user_id FROM user_sessions s1 JOIN user_sessions s2 ON s2.ip = s1.ip
    WHERE s1.user_id = ? AND s1.ip IS NOT NULL`).all(userId);
  for (const r of rows) ids.add(r.user_id);
  if (ip) for (const r of db.prepare('SELECT DISTINCT user_id FROM user_sessions WHERE ip = ?').all(ip)) ids.add(r.user_id);
  return [...ids];
}

// Throws if another account on the same IP already claimed this kind + period.
function assertNoAltClaim(db, userId, kind, period, ip) {
  if (!config.rewards.ipGuard) return;
  period = String(period);
  const others = linkedAccounts(db, userId, ip).filter((id) => id !== userId);
  const byIp = ip ? db.prepare('SELECT 1 FROM reward_claims WHERE kind = ? AND period = ? AND ip = ? AND user_id != ?').get(kind, period, ip, userId) : null;
  const byLink = others.length ? db.prepare(`SELECT 1 FROM reward_claims WHERE kind = ? AND period = ? AND user_id IN (${others.map(() => '?').join(',')})`).get(kind, period, ...others) : null;
  if (byIp || byLink) throw new AppError('Another account on your network has already claimed this. One per player.', 403);
}

// Records a claim (inside tx). Returns false if this player already has one for the kind + period.
function recordClaim(db, userId, { kind, period, ip = null, amount = 0, detail = null, now = Date.now() }) {
  const r = db.prepare('INSERT OR IGNORE INTO reward_claims (user_id, kind, period, ip, amount, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(userId, kind, String(period), ip, amount, detail ? JSON.stringify(detail) : null, now);
  return r.changes === 1;
}
const claimed = (db, userId, kind, period) => db.prepare('SELECT * FROM reward_claims WHERE user_id = ? AND kind = ? AND period = ?').get(userId, kind, String(period));

// Shared eligibility checks. Throws an AppError naming the first thing that's missing.
function assertEligible(db, userId, { minLevel = 0, requireKyc = false, requireDeposit = false, minWager = 0, wagerHours = 24, what = 'claim this', now = Date.now() } = {}) {
  limits.assertNotExcluded(db, userId, what, now);
  const u = db.prepare('SELECT kyc_status, is_admin FROM users WHERE id = ?').get(userId);
  if (!u) throw new AppError('Player not found', 404);
  if (requireKyc && u.kyc_status !== 'approved') throw new AppError(`Verify your identity (KYC) to ${what}`, 403);
  const level = vip.level(db, userId).level;
  if (level < minLevel) throw new AppError(`Reach level ${minLevel} to ${what}`, 403);
  if (requireDeposit && !db.prepare("SELECT 1 FROM deposits WHERE user_id = ? AND status = 'credited'").get(userId)) {
    throw new AppError(`Make a deposit to ${what}`, 403);
  }
  if (minWager > 0) {
    const w = weightedWager(db, userId, now - wagerHours * 3_600_000, now + 1000);
    if (w < minWager) throw new AppError(`Wager ${fmt(minWager)} Coins in the last ${wagerHours === 24 ? '24 hours' : `${wagerHours} hours`} to ${what} (${fmt(w)} so far)`, 403);
  }
  return { level };
}

// ------------------------------------------------------------------ Admin-editable settings
// type: bool | int | coins (cents, entered as Coins) | coinsList (list of cents) | levelCoins ([[level, cents]]) | weights ([[cents, weight]])
const EDITABLE = {
  rain: {
    title: 'Chat rain',
    fields: {
      enabled: ['bool', 'On'], everyMinutes: ['int', 'Every (minutes)', 5, 1440], potCoins: ['coins', 'House pot', 0, 120_000_00],
      joinSeconds: ['int', 'Open for (seconds)', 15, 600], maxEntries: ['int', 'Max players per rain', 2, 1000],
      minLevel: ['int', 'Min level to join', 0, 10000], minWager24h: ['coins', 'Min wagered last 24h', 0, 1_200_000_00],
      chattedWithinMinutes: ['int', 'Must have chatted in the last (minutes, 0 = off)', 0, 10080], requireKyc: ['bool', 'KYC needed to join'],
    },
  },
  races: {
    title: 'Wager races',
    fields: {
      enabled: ['bool', 'On'], 'daily.prizes': ['coinsList', 'Daily prizes (1st, 2nd, ...)'], 'daily.minWager': ['coins', 'Daily min wager to place', 0, 1_200_000_00],
      'weekly.prizes': ['coinsList', 'Weekly prizes (1st, 2nd, ...)'], 'weekly.minWager': ['coins', 'Weekly min wager to place', 0, 12_000_000_00],
    },
  },
  reload: {
    title: 'Reload bonuses',
    fields: {
      enabled: ['bool', 'On'], daily: ['levelCoins', 'Daily (level: Coins, ...)'], weekly: ['levelCoins', 'Weekly (level: Coins, ...)'],
      capEdgeShare: ['share', 'Cap: share of house edge on last period\'s wagering', 0, 1],
    },
  },
  dailyCase: {
    title: 'Daily free case',
    fields: { enabled: ['bool', 'On'], minLevel: ['int', 'Min level', 0, 10000], requireDeposit: ['bool', 'Needs a deposit'], prizes: ['weights', 'Prizes (Coins x weight, ...)'] },
  },
  achievements: {
    title: 'Achievements',
    fields: { enabled: ['bool', 'On'] }, // rewards per achievement are added below
  },
};

function fieldsFor(section) {
  const s = EDITABLE[section];
  if (!s) return null;
  if (section !== 'achievements') return s.fields;
  const out = { ...s.fields };
  for (const id of Object.keys(config.achievements.rewards)) out[`rewards.${id}`] = ['coins', `Reward: ${id}`, 0, 12_000_00];
  return out;
}
const getPath = (o, p) => p.split('.').reduce((x, k) => x?.[k], o);
function setPath(o, p, v) { const ks = p.split('.'); const last = ks.pop(); ks.reduce((x, k) => (x[k] ||= {}), o)[last] = v; }

// Turns one admin form value into the stored value, or throws.
function parseField([type, label, min = 0, max = Number.MAX_SAFE_INTEGER], raw) {
  const num = (s) => { const n = Number(String(s).trim()); if (!Number.isFinite(n)) throw new AppError(`${label}: not a number`); return n; };
  const cents = (s) => { const n = Math.round(num(s) * 100); if (n < 0 || n > 12_000_000_00) throw new AppError(`${label}: out of range`); return n; };
  const list = (s) => (Array.isArray(s) ? s : String(s).split(',')).map((x) => String(x).trim()).filter(Boolean);
  switch (type) {
    case 'bool': return raw === true || raw === 'true' || raw === 1 || raw === '1' || raw === 'on';
    case 'int': { const n = num(raw); if (!Number.isInteger(n) || n < min || n > max) throw new AppError(`${label}: ${min}-${max}`); return n; }
    case 'share': { const n = num(raw); if (n < min || n > max) throw new AppError(`${label}: ${min}-${max}`); return n; }
    case 'coins': { const n = cents(raw); if (n < min || n > max) throw new AppError(`${label}: ${fmt(min)}-${fmt(max)} Coins`); return n; }
    case 'coinsList': { const l = list(raw).map(cents); if (l.length > 50) throw new AppError(`${label}: at most 50 places`); return l; }
    case 'levelCoins': return list(raw).map((p) => {
      const m = p.match(/^(\d+)\s*:\s*([\d.]+)$/);
      if (!m) throw new AppError(`${label}: write it as level: Coins, e.g. 10: 12`);
      return [Number(m[1]), cents(m[2])];
    }).sort((a, b) => a[0] - b[0]);
    case 'weights': {
      const l = list(raw).map((p) => {
        const m = p.match(/^([\d.]+)\s*x\s*(\d+)$/i);
        if (!m) throw new AppError(`${label}: write each prize as Coins x weight, e.g. 0.10 x 500`);
        const c = cents(m[1]);
        if (c <= 0 || Number(m[2]) <= 0) throw new AppError(`${label}: prizes and weights must be above 0`);
        return [c, Number(m[2])];
      });
      if (!l.length || l.length > 20) throw new AppError(`${label}: 1-20 prizes`);
      return l;
    }
    default: throw new Error(`unknown field type ${type}`);
  }
}

// Shown on the admin form: every editable value, in the units the admin types.
function formValue(type, v) {
  switch (type) {
    case 'coins': return v / 100;
    case 'coinsList': return v.map((c) => c / 100).join(', ');
    case 'levelCoins': return v.map(([l, c]) => `${l}: ${c / 100}`).join(', ');
    case 'weights': return v.map(([c, w]) => `${c / 100} x ${w}`).join(', ');
    default: return v;
  }
}

function settingsView() {
  return Object.keys(EDITABLE).map((section) => ({
    section, title: EDITABLE[section].title,
    fields: Object.entries(fieldsFor(section)).map(([key, f]) => ({ key, type: f[0], label: f[1], value: formValue(f[0], getPath(config[section], key)) })),
  }));
}

function saveSettings(db, section, values, adminId, now = Date.now()) {
  const fields = fieldsFor(section);
  if (!fields) throw new AppError('Unknown settings section', 404);
  const parsed = {};
  for (const [key, f] of Object.entries(fields)) if (values && key in values) parsed[key] = parseField(f, values[key]);
  if (!Object.keys(parsed).length) throw new AppError('Nothing to save');
  const stored = JSON.parse(db.prepare('SELECT value FROM reward_settings WHERE section = ?').get(section)?.value || '{}');
  Object.assign(stored, parsed);
  db.prepare(`INSERT INTO reward_settings (section, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(section) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(section, JSON.stringify(stored), adminId, now);
  for (const [k, v] of Object.entries(parsed)) setPath(config[section], k, v);
  return { section, changed: parsed };
}

function loadSettings(db) {
  for (const r of db.prepare('SELECT section, value FROM reward_settings').all()) {
    const fields = fieldsFor(r.section);
    if (!fields) continue;
    let stored;
    try { stored = JSON.parse(r.value); } catch { continue; }
    for (const [k, v] of Object.entries(stored)) if (fields[k]) setPath(config[r.section], k, v);
  }
}

module.exports = {
  init, grant, weightedWager, linkedAccounts, assertNoAltClaim, recordClaim, claimed, assertEligible,
  settingsView, saveSettings, loadSettings, sqlTime, dayKey, dayStart, displayName, fmt, DAY,
};
