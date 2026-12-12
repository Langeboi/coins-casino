// Responsible gambling: deposit limits, take-a-break and self-exclusion.
const config = require('./config');
const { AppError } = require('./errors');

const PERIODS = { day: 24 * 3600 * 1000, week: 7 * 24 * 3600 * 1000, month: 30 * 24 * 3600 * 1000 };
const HOUR = 3600 * 1000;

// Applies any pending change whose waiting time has passed, then returns the rows keyed by period.
function rows(db, userId, now = Date.now()) {
  db.prepare('UPDATE deposit_limits SET amount = pending_amount, pending_amount = NULL, has_pending = 0, pending_from = NULL WHERE user_id = ? AND has_pending = 1 AND pending_from <= ?')
    .run(userId, now);
  const out = {};
  for (const r of db.prepare('SELECT * FROM deposit_limits WHERE user_id = ?').all(userId)) out[r.period] = r;
  return out;
}

// Coins deposited (or on the way) inside the rolling window. Failed and expired requests don't count.
function depositedSince(db, userId, sinceMs) {
  const since = new Date(sinceMs).toISOString().slice(0, 19).replace('T', ' ');
  return db.prepare(`SELECT COALESCE(SUM(CASE WHEN status = 'credited' THEN coins_credited ELSE coins_requested END), 0) AS n
    FROM deposits WHERE user_id = ? AND created_at >= ? AND status NOT IN ('failed', 'expired', 'held', 'returned')`).get(userId, since).n;
}

function depositLimits(db, userId, now = Date.now()) {
  const r = rows(db, userId, now);
  return Object.keys(PERIODS).map((period) => {
    const row = r[period];
    const limit = row ? row.amount : null;
    const used = depositedSince(db, userId, now - PERIODS[period]);
    return {
      period, limit, used, remaining: limit === null ? null : Math.max(0, limit - used),
      pending: row && row.has_pending ? { limit: row.pending_amount, from: new Date(row.pending_from).toISOString() } : null,
    };
  });
}

// limit: Coins (number) or null/'' to remove.
function setDepositLimit(db, userId, period, limit, now = Date.now()) {
  if (!PERIODS[period]) throw new AppError('Period must be day, week or month');
  let cents = null;
  if (limit !== null && limit !== undefined && limit !== '') {
    cents = Math.round(Number(limit) * 100);
    if (!Number.isFinite(cents) || cents < 1_00 || cents > 10_000_000_00) throw new AppError('Limit must be between 1 and 10,000,000 Coins');
  }
  const current = rows(db, userId, now)[period];
  const curAmount = current ? current.amount : null;
  const isDecrease = cents !== null && (curAmount === null || cents <= curAmount);
  if (isDecrease) {
    db.prepare(`INSERT INTO deposit_limits (user_id, period, amount) VALUES (?, ?, ?)
      ON CONFLICT (user_id, period) DO UPDATE SET amount = excluded.amount, pending_amount = NULL, has_pending = 0, pending_from = NULL`).run(userId, period, cents);
    return { applied: true };
  }
  if (cents === curAmount) return { applied: true };
  const from = now + config.responsibleGambling.limitIncreaseDelayHours * HOUR;
  db.prepare(`INSERT INTO deposit_limits (user_id, period, amount, pending_amount, has_pending, pending_from) VALUES (?, ?, NULL, ?, 1, ?)
    ON CONFLICT (user_id, period) DO UPDATE SET pending_amount = excluded.pending_amount, has_pending = 1, pending_from = excluded.pending_from`).run(userId, period, cents, from);
  return { applied: false, from: new Date(from).toISOString() };
}

function cancelPending(db, userId, period) {
  db.prepare('UPDATE deposit_limits SET pending_amount = NULL, has_pending = 0, pending_from = NULL WHERE user_id = ? AND period = ?').run(userId, period);
}

// Throws if this deposit would break one of the user's limits.
function checkDeposit(db, userId, coins, now = Date.now()) {
  assertNotExcluded(db, userId, 'deposit', now);
  for (const l of depositLimits(db, userId, now)) {
    if (l.limit !== null && l.used + coins > l.limit) {
      throw new AppError(`This would go over your ${l.period === 'day' ? 'daily' : `${l.period}ly`} deposit limit. You can deposit ${(l.remaining / 100).toFixed(2)} more Coins right now.`, 403);
    }
  }
}

function activeExclusion(db, userId, now = Date.now()) {
  const e = db.prepare('SELECT kind, until FROM exclusions WHERE user_id = ? AND until > ? ORDER BY until DESC LIMIT 1').get(userId, now);
  return e ? { kind: e.kind, until: new Date(e.until).toISOString() } : null;
}

function assertNotExcluded(db, userId, what = 'play', now = Date.now()) {
  const e = activeExclusion(db, userId, now);
  if (e) {
    const label = e.kind === 'break' ? 'You are taking a break' : 'You are self-excluded';
    throw new AppError(`${label} until ${e.until.slice(0, 16).replace('T', ' ')} UTC, so you can't ${what} right now. You can still withdraw.`, 403);
  }
}

function startExclusion(db, userId, kind, length, now = Date.now()) {
  const table = kind === 'break' ? config.responsibleGambling.breaks : kind === 'self_exclusion' ? config.responsibleGambling.selfExclusions : null;
  if (!table || !table[length]) throw new AppError('Choose a valid length');
  const until = now + table[length] * HOUR;
  const cur = activeExclusion(db, userId, now);
  // A new exclusion can only extend the current one, never shorten it.
  if (cur && new Date(cur.until).getTime() >= until) throw new AppError('You already have a longer break or exclusion running');
  db.prepare('INSERT INTO exclusions (user_id, kind, until) VALUES (?, ?, ?)').run(userId, kind, until);
  return activeExclusion(db, userId, now);
}

function status(db, userId, now = Date.now()) {
  const rg = config.responsibleGambling;
  return {
    depositLimits: depositLimits(db, userId, now),
    exclusion: activeExclusion(db, userId, now),
    options: { breaks: Object.keys(rg.breaks), selfExclusions: Object.keys(rg.selfExclusions), limitIncreaseDelayHours: rg.limitIncreaseDelayHours },
  };
}

module.exports = { status, setDepositLimit, cancelPending, checkDeposit, assertNotExcluded, startExclusion, activeExclusion, depositLimits, PERIODS };
