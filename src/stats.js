// Admin analytics. Read-only queries over the ledger tables.
// Everything is generic over bets.game, so new games show up without code changes.
// All amounts are integer cents (1 Coin = 100). All times are UTC, as stored by SQLite datetime('now').
const { AppError } = require('./errors');

const BUCKETS = {
  hour: (col) => `strftime('%Y-%m-%d %H:00', ${col})`,
  day: (col) => `date(${col})`,
  week: (col) => `date(${col}, '-' || ((CAST(strftime('%w', ${col}) AS INTEGER) + 6) % 7) || ' days')`, // Monday start
  month: (col) => `strftime('%Y-%m-01', ${col})`,
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BUCKETS = 1000;

// Parses ?from=YYYY-MM-DD&to=YYYY-MM-DD&bucket=day. Both dates inclusive; omitted means unbounded.
function parseRange(q = {}) {
  const from = q.from ? String(q.from) : null;
  const to = q.to ? String(q.to) : null;
  for (const d of [from, to]) if (d && (!DATE_RE.test(d) || Number.isNaN(Date.parse(d)))) throw new AppError('Dates must be YYYY-MM-DD');
  if (from && to && from > to) throw new AppError('"from" must be on or before "to"');
  let bucket = q.bucket ? String(q.bucket) : null;
  if (bucket && !BUCKETS[bucket]) throw new AppError('bucket must be hour, day, week or month');
  if (!bucket) {
    const days = from && to ? (Date.parse(to) - Date.parse(from)) / 864e5 + 1 : Infinity;
    bucket = days <= 2 ? 'hour' : days <= 120 ? 'day' : days <= 730 ? 'week' : 'month';
  }
  return { from, to, bucket };
}

// SQL fragment + params restricting col to the range. Stress-test bots (users.is_bot) are left out, unless
// bots is true (one player's own page). The player column comes from the table alias in col (u.id or x.user_id).
const NOT_BOT = (alias) => `${alias === 'u' ? 'u.id' : `${alias}.user_id`} NOT IN (SELECT id FROM users WHERE is_bot = 1)`;
function where(range, col, { bots = false } = {}) {
  const parts = [];
  const params = [];
  if (!bots) parts.push(NOT_BOT(/\b([a-z]+)\.created_at/.exec(col)[1]));
  if (range.from) { parts.push(`${col} >= ?`); params.push(range.from); }
  if (range.to) { parts.push(`${col} < date(?, '+1 day')`); params.push(range.to); }
  return { sql: parts.length ? parts.join(' AND ') : '1=1', params };
}

const rtp = (wagered, paid) => (wagered > 0 ? paid / wagered : null);

// Lists every bucket key between the range ends (or the data's ends) so charts have no gaps.
function bucketKeys(range, seenKeys) {
  const sorted = [...seenKeys].sort();
  const start = range.from || (sorted[0] && sorted[0].slice(0, 10));
  const end = range.to || (sorted.length && sorted[sorted.length - 1].slice(0, 10)) || null;
  if (!start || !end) return sorted;
  const keys = [];
  const d = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T23:59:59Z`);
  const iso = (x) => x.toISOString().slice(0, 10);
  if (range.bucket === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  if (range.bucket === 'month') d.setUTCDate(1);
  while (d <= last && keys.length < MAX_BUCKETS) {
    if (range.bucket === 'hour') { keys.push(`${iso(d)} ${String(d.getUTCHours()).padStart(2, '0')}:00`); d.setUTCHours(d.getUTCHours() + 1); }
    else if (range.bucket === 'day') { keys.push(iso(d)); d.setUTCDate(d.getUTCDate() + 1); }
    else if (range.bucket === 'week') { keys.push(iso(d)); d.setUTCDate(d.getUTCDate() + 7); }
    else { keys.push(iso(d)); d.setUTCMonth(d.getUTCMonth() + 1); }
  }
  for (const k of sorted) if (!keys.includes(k)) keys.push(k);
  return keys.sort();
}

// Merges several {bucket, ...metrics} row sets into one gap-free series.
function mergeSeries(range, sets) {
  const map = new Map();
  for (const rows of sets) for (const r of rows) map.set(r.bucket, { ...(map.get(r.bucket) || {}), ...r });
  const keys = bucketKeys(range, map.keys());
  const fields = new Set(sets.flatMap((rows) => rows.flatMap((r) => Object.keys(r))));
  fields.delete('bucket');
  return keys.map((k) => {
    const row = { bucket: k };
    for (const f of fields) row[f] = map.get(k)?.[f] ?? 0;
    return row;
  });
}

function createStats(db) {
  const all = (sql, params = []) => db.prepare(sql).all(...params);
  const one = (sql, params = []) => db.prepare(sql).get(...params);

  // Only settled bets count: an active blackjack hand can still change size.
  const BET_AGG = `COUNT(*) AS rounds, COUNT(DISTINCT b.user_id) AS players,
    COALESCE(SUM(b.amount), 0) AS wagered, COALESCE(SUM(b.payout), 0) AS paid,
    COALESCE(SUM(b.amount - b.payout), 0) AS ggr, COALESCE(MAX(b.amount), 0) AS max_bet,
    COALESCE(MAX(b.payout - b.amount), 0) AS biggest_win,
    COALESCE(SUM(CASE WHEN b.payout > b.amount THEN 1 ELSE 0 END), 0) AS winning_rounds`;
  const withRtp = (r) => ({ ...r, rtp: rtp(r.wagered, r.paid), avg_bet: r.rounds ? Math.round(r.wagered / r.rounds) : 0, player_win_rate: r.rounds ? r.winning_rounds / r.rounds : null });

  function betSeries(range, extraSql = '', extraParams = []) {
    const w = where(range, 'b.created_at');
    return all(`SELECT ${BUCKETS[range.bucket]('b.created_at')} AS bucket, COUNT(*) AS rounds, COUNT(DISTINCT b.user_id) AS players,
      COALESCE(SUM(b.amount), 0) AS wagered, COALESCE(SUM(b.payout), 0) AS paid, COALESCE(SUM(b.amount - b.payout), 0) AS ggr
      FROM bets b WHERE b.status = 'settled' AND ${w.sql} ${extraSql} GROUP BY bucket`, [...w.params, ...extraParams]);
  }

  function biggestWins(range, extraSql = '', extraParams = [], limit = 10) {
    const w = where(range, 'b.created_at');
    return all(`SELECT b.id, b.game, b.user_id, u.email, b.amount, b.payout, b.payout - b.amount AS profit,
      CASE WHEN b.amount > 0 THEN CAST(b.payout AS REAL) / b.amount END AS multiplier, b.created_at
      FROM bets b JOIN users u ON u.id = b.user_id
      WHERE b.status = 'settled' AND b.payout > b.amount AND ${w.sql} ${extraSql}
      ORDER BY profit DESC, b.id DESC LIMIT ?`, [...w.params, ...extraParams, limit]);
  }

  function overview(q) {
    const range = parseRange(q);
    const wb = where(range, 'b.created_at');
    const bets = withRtp(one(`SELECT ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND ${wb.sql}`, wb.params));
    const wd = where(range, 'COALESCE(d.credited_at, d.created_at)');
    const dep = one(`SELECT COUNT(*) AS count, COUNT(DISTINCT d.user_id) AS depositors, COALESCE(SUM(d.coins_credited), 0) AS coins
      FROM deposits d WHERE d.status = 'credited' AND ${wd.sql}`, wd.params);
    const ftd = one(`SELECT COUNT(*) AS n FROM deposits d WHERE d.status = 'credited' AND ${wd.sql}
      AND d.id = (SELECT MIN(d2.id) FROM deposits d2 WHERE d2.user_id = d.user_id AND d2.status = 'credited')`, wd.params).n;
    const ww = where(range, 'w.created_at');
    const wdr = one(`SELECT COUNT(*) AS count, COALESCE(SUM(w.coins - w.fee), 0) AS coins,
      COALESCE(SUM(CASE WHEN w.status = 'sent' THEN w.coins END), 0) AS sent,
      COALESCE(SUM(CASE WHEN w.status IN ('pending_review', 'processing') THEN w.coins END), 0) AS pending,
      COALESCE(SUM(CASE WHEN w.status != 'cancelled' THEN w.fee END), 0) AS fees
      FROM withdrawals w WHERE w.status NOT IN ('failed', 'rejected') AND ${ww.sql}`, ww.params);
    const wt = where(range, 't.created_at');
    const ledgerByType = all(`SELECT t.type, COUNT(*) AS count, COALESCE(SUM(t.amount), 0) AS amount FROM transactions t WHERE ${wt.sql} GROUP BY t.type ORDER BY t.type`, wt.params);
    const sumType = (type) => ledgerByType.find((r) => r.type === type)?.amount || 0;
    const bonusCost = sumType('bonus') + sumType('bonus_forfeit') + sumType('rakeback') + sumType('vip_reward') + sumType('affiliate') + sumType('reward'); // forfeits are negative; reward = free promos paid as cash
    const wu = where(range, 'u.created_at');
    const signups = one(`SELECT COUNT(*) AS n FROM users u WHERE ${wu.sql}`, wu.params).n;

    const series = mergeSeries(range, [
      betSeries(range),
      all(`SELECT ${BUCKETS[range.bucket]('COALESCE(d.credited_at, d.created_at)')} AS bucket, COALESCE(SUM(d.coins_credited), 0) AS deposits
        FROM deposits d WHERE d.status = 'credited' AND ${wd.sql} GROUP BY bucket`, wd.params),
      all(`SELECT ${BUCKETS[range.bucket]('w.created_at')} AS bucket, COALESCE(SUM(w.coins - w.fee), 0) AS withdrawals
        FROM withdrawals w WHERE w.status NOT IN ('failed', 'rejected') AND ${ww.sql} GROUP BY bucket`, ww.params),
      all(`SELECT ${BUCKETS[range.bucket]('u.created_at')} AS bucket, COUNT(*) AS signups FROM users u WHERE ${wu.sql} GROUP BY bucket`, wu.params),
    ]);

    return {
      range,
      kpis: {
        ...bets,
        ngr: bets.ggr - bonusCost,
        bonus_cost: bonusCost,
        withdrawal_fees: wdr.fees, // early-withdrawal fees kept (deposits not wagered 3x)
        rakeback: sumType('rakeback'),
        vip_rewards: sumType('vip_reward'),
        affiliate_commission: sumType('affiliate'),
        rewards: sumType('reward'), // rain, races, reloads, daily case, achievements, cash promo codes
        deposits: dep.coins, deposit_count: dep.count, depositors: dep.depositors, first_time_depositors: ftd,
        withdrawals: wdr.coins, withdrawal_count: wdr.count, withdrawals_sent: wdr.sent, withdrawals_pending: wdr.pending,
        net_deposits: dep.coins - wdr.coins,
        signups,
      },
      // Right-now figures, not limited to the range.
      live: {
        player_balances: one('SELECT COALESCE(SUM(balance), 0) AS n FROM users WHERE is_bot = 0').n,
        players_total: one('SELECT COUNT(*) AS n FROM users WHERE is_bot = 0').n,
        open_blackjack_hands: one("SELECT COUNT(*) AS n FROM bets b WHERE status = 'active' AND " + NOT_BOT('b')).n,
        withdrawals_pending_review: one("SELECT COUNT(*) AS n FROM withdrawals WHERE status = 'pending_review'").n,
        kyc_pending: one("SELECT COUNT(*) AS n FROM users WHERE kyc_status = 'pending'").n,
        active_bonuses: one("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM bonuses WHERE status = 'active'"),
      },
      ledger_by_type: ledgerByType,
      series,
    };
  }

  function games(q) {
    const range = parseRange(q);
    const wb = where(range, 'b.created_at');
    const rows = all(`SELECT b.game, ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND ${wb.sql} GROUP BY b.game ORDER BY wagered DESC`, wb.params).map(withRtp);
    const perGame = all(`SELECT ${BUCKETS[range.bucket]('b.created_at')} AS bucket, b.game, COALESCE(SUM(b.amount), 0) AS wagered, COALESCE(SUM(b.amount - b.payout), 0) AS ggr
      FROM bets b WHERE b.status = 'settled' AND ${wb.sql} GROUP BY bucket, b.game`, wb.params);
    const keys = bucketKeys(range, new Set(perGame.map((r) => r.bucket)));
    const series = keys.map((k) => {
      const row = { bucket: k };
      for (const g of rows) {
        const hit = perGame.find((r) => r.bucket === k && r.game === g.game);
        row[`${g.game}:wagered`] = hit?.wagered || 0;
        row[`${g.game}:ggr`] = hit?.ggr || 0;
      }
      return row;
    });
    return { range, games: rows, series, biggest_wins: biggestWins(range) };
  }

  function game(name, q) {
    const range = parseRange(q);
    const g = String(name);
    const wb = where(range, 'b.created_at');
    const totals = withRtp(one(`SELECT ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND b.game = ? AND ${wb.sql}`, [g, ...wb.params]));
    const series = mergeSeries(range, [betSeries(range, 'AND b.game = ?', [g])]);
    const topPlayers = all(`SELECT b.user_id, u.email, COUNT(*) AS rounds, SUM(b.amount) AS wagered, SUM(b.payout) AS paid, SUM(b.amount - b.payout) AS ggr
      FROM bets b JOIN users u ON u.id = b.user_id WHERE b.status = 'settled' AND b.game = ? AND ${wb.sql}
      GROUP BY b.user_id, u.email ORDER BY wagered DESC LIMIT 20`, [g, ...wb.params]);
    // Bet sizes in Coins: <1, 1-5, 5-10, 10-50, 50-100, 100-500, 500+
    const edges = [0, 100, 500, 1000, 5000, 10000, 50000];
    const sizes = all(`SELECT CASE ${edges.slice(1).map((e, i) => `WHEN b.amount < ${e} THEN ${i}`).join(' ')} ELSE ${edges.length - 1} END AS idx,
      COUNT(*) AS rounds, SUM(b.amount) AS wagered, SUM(b.amount - b.payout) AS ggr
      FROM bets b WHERE b.status = 'settled' AND b.game = ? AND ${wb.sql} GROUP BY idx`, [g, ...wb.params]);
    const label = (i) => (i === edges.length - 1 ? `${edges[i] / 100}+` : `${edges[i] / 100}–${edges[i + 1] / 100}`);
    const betSizes = edges.map((_, i) => ({ label: label(i), ...(sizes.find((s) => s.idx === i) || { rounds: 0, wagered: 0, ggr: 0 }), idx: undefined }));
    return { range, game: g, totals, series, top_players: topPlayers, bet_sizes: betSizes, biggest_wins: biggestWins(range, 'AND b.game = ?', [g], 20) };
  }

  const USER_SORTS = { wagered: 'wagered', ggr: 'ggr', rounds: 'rounds', deposits: 'deposits', withdrawals: 'withdrawals', net_deposits: 'net_deposits', balance: 'u.balance', created_at: 'u.created_at', last_bet: 'last_bet' };

  // Player leaderboard. Activity columns are within the range; balance and status are current.
  function users(q) {
    const range = parseRange(q);
    const sort = USER_SORTS[q.sort] ? q.sort : 'wagered';
    const dir = q.dir === 'asc' ? 'ASC' : 'DESC';
    const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 500);
    const offset = Math.max(Number(q.offset) || 0, 0);
    const wb = where(range, 'b.created_at');
    const wd = where(range, 'COALESCE(d.credited_at, d.created_at)');
    const ww = where(range, 'w.created_at');
    const search = String(q.q || '').trim();
    const sFilter = search ? 'AND (u.email LIKE ? OR u.first_name LIKE ? OR u.last_name LIKE ? OR CAST(u.id AS TEXT) = ?)' : '';
    const sParams = search ? [`%${search}%`, `%${search}%`, `%${search}%`, search] : [];
    const activeOnly = q.active === '1' ? 'AND (COALESCE(bt.rounds, 0) > 0 OR COALESCE(dp.deposits, 0) > 0)' : '';
    const base = `FROM users u
      LEFT JOIN (SELECT b.user_id, COUNT(*) AS rounds, SUM(b.amount) AS wagered, SUM(b.payout) AS paid, SUM(b.amount - b.payout) AS ggr, MAX(b.created_at) AS last_bet
        FROM bets b WHERE b.status = 'settled' AND ${wb.sql} GROUP BY b.user_id) bt ON bt.user_id = u.id
      LEFT JOIN (SELECT d.user_id, SUM(d.coins_credited) AS deposits, COUNT(*) AS deposit_count FROM deposits d WHERE d.status = 'credited' AND ${wd.sql} GROUP BY d.user_id) dp ON dp.user_id = u.id
      LEFT JOIN (SELECT w.user_id, SUM(w.coins - w.fee) AS withdrawals FROM withdrawals w WHERE w.status NOT IN ('failed', 'rejected') AND ${ww.sql} GROUP BY w.user_id) wt ON wt.user_id = u.id
      WHERE 1=1 ${q.bots === '1' ? '' : 'AND u.is_bot = 0'} ${sFilter} ${activeOnly}`;
    const params = [...wb.params, ...wd.params, ...ww.params, ...sParams];
    const rows = all(`SELECT u.id, u.email, u.first_name, u.last_name, u.country, u.balance, u.kyc_status, u.is_admin, u.created_at,
      COALESCE(bt.rounds, 0) AS rounds, COALESCE(bt.wagered, 0) AS wagered, COALESCE(bt.paid, 0) AS paid, COALESCE(bt.ggr, 0) AS ggr, bt.last_bet,
      COALESCE(dp.deposits, 0) AS deposits, COALESCE(dp.deposit_count, 0) AS deposit_count, COALESCE(wt.withdrawals, 0) AS withdrawals,
      COALESCE(dp.deposits, 0) - COALESCE(wt.withdrawals, 0) AS net_deposits
      ${base} ORDER BY ${USER_SORTS[sort]} ${dir} NULLS LAST, u.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
    const total = one(`SELECT COUNT(*) AS n ${base}`, params).n;
    return { range, sort, dir: dir.toLowerCase(), total, limit, offset, users: rows.map((r) => ({ ...r, rtp: rtp(r.wagered, r.paid) })) };
  }

  function user(id, q) {
    const range = parseRange(q);
    const u = one(`SELECT id, email, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, phone, balance, kyc_status, kyc_note,
      is_admin, wants_welcome_bonus, created_at FROM users WHERE id = ?`, [Number(id)]);
    if (!u) throw new AppError('User not found', 404);
    const wb = where(range, 'b.created_at', { bots: true });
    const lifetime = withRtp(one(`SELECT ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND b.user_id = ?`, [u.id]));
    const inRange = withRtp(one(`SELECT ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND b.user_id = ? AND ${wb.sql}`, [u.id, ...wb.params]));
    const byGame = all(`SELECT b.game, ${BET_AGG} FROM bets b WHERE b.status = 'settled' AND b.user_id = ? AND ${wb.sql} GROUP BY b.game ORDER BY wagered DESC`, [u.id, ...wb.params]).map(withRtp);
    const money = one(`SELECT
      (SELECT COALESCE(SUM(coins_credited), 0) FROM deposits WHERE user_id = ?1 AND status = 'credited') AS deposits,
      (SELECT COUNT(*) FROM deposits WHERE user_id = ?1 AND status = 'credited') AS deposit_count,
      (SELECT COALESCE(SUM(coins - fee), 0) FROM withdrawals WHERE user_id = ?1 AND status NOT IN ('failed', 'rejected')) AS withdrawals,
      (SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE user_id = ?1 AND type IN ('bonus', 'bonus_forfeit')) AS bonus_net,
      (SELECT MIN(created_at) FROM bets WHERE user_id = ?1) AS first_bet,
      (SELECT MAX(created_at) FROM bets WHERE user_id = ?1) AS last_bet`, [u.id]);
    const series = mergeSeries(range, [betSeries(range, 'AND b.user_id = ?', [u.id])]);
    return {
      range,
      user: u,
      lifetime: { ...lifetime, ...money, net_deposits: money.deposits - money.withdrawals },
      in_range: inRange,
      by_game: byGame,
      series,
      biggest_wins: biggestWins({ bucket: range.bucket, from: null, to: null }, 'AND b.user_id = ?', [u.id], 10),
      recent_bets: all('SELECT id, game, amount, payout, status, created_at FROM bets WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]),
      deposits: all('SELECT id, currency, crypto_amount, coins_requested, coins_credited, status, created_at, credited_at FROM deposits WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]),
      withdrawals: all('SELECT id, currency, address, coins, crypto_amount, status, note, created_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC LIMIT 50', [u.id]),
      bonuses: all('SELECT id, kind, amount, wager_required, wagered, status, created_at FROM bonuses WHERE user_id = ? ORDER BY id DESC', [u.id]),
      transactions: all('SELECT id, type, amount, balance_after, ref, created_at FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100', [u.id]),
    };
  }

  function payments(q) {
    const range = parseRange(q);
    const wd = where(range, 'COALESCE(d.credited_at, d.created_at)');
    const ww = where(range, 'w.created_at');
    const depositsByCoin = all(`SELECT d.currency, COUNT(*) AS count, COUNT(DISTINCT d.user_id) AS users, SUM(d.coins_credited) AS coins,
      CAST(AVG(d.coins_credited) AS INTEGER) AS avg, MAX(d.coins_credited) AS max
      FROM deposits d WHERE d.status = 'credited' AND ${wd.sql} GROUP BY d.currency ORDER BY coins DESC`, wd.params);
    const depositsByStatus = all(`SELECT d.status, COUNT(*) AS count, SUM(d.coins_requested) AS coins_requested, SUM(d.coins_credited) AS coins_credited
      FROM deposits d WHERE ${where(range, 'd.created_at').sql} GROUP BY d.status ORDER BY count DESC`, where(range, 'd.created_at').params);
    const withdrawalsByCoin = all(`SELECT w.currency, COUNT(*) AS count, COUNT(DISTINCT w.user_id) AS users, SUM(w.coins) AS coins,
      CAST(AVG(w.coins) AS INTEGER) AS avg, MAX(w.coins) AS max
      FROM withdrawals w WHERE w.status NOT IN ('failed', 'rejected') AND ${ww.sql} GROUP BY w.currency ORDER BY coins DESC`, ww.params);
    const withdrawalsByStatus = all(`SELECT w.status, COUNT(*) AS count, SUM(w.coins) AS coins FROM withdrawals w WHERE ${ww.sql} GROUP BY w.status ORDER BY count DESC`, ww.params);
    const series = mergeSeries(range, [
      all(`SELECT ${BUCKETS[range.bucket]('COALESCE(d.credited_at, d.created_at)')} AS bucket, SUM(d.coins_credited) AS deposits, COUNT(*) AS deposit_count
        FROM deposits d WHERE d.status = 'credited' AND ${wd.sql} GROUP BY bucket`, wd.params),
      all(`SELECT ${BUCKETS[range.bucket]('w.created_at')} AS bucket, SUM(w.coins - w.fee) AS withdrawals, COUNT(*) AS withdrawal_count
        FROM withdrawals w WHERE w.status NOT IN ('failed', 'rejected') AND ${ww.sql} GROUP BY bucket`, ww.params),
    ]).map((r) => ({ ...r, net: r.deposits - r.withdrawals }));
    const coinSeriesRows = all(`SELECT ${BUCKETS[range.bucket]('COALESCE(d.credited_at, d.created_at)')} AS bucket, d.currency, SUM(d.coins_credited) AS coins
      FROM deposits d WHERE d.status = 'credited' AND ${wd.sql} GROUP BY bucket, d.currency`, wd.params);
    const coinKeys = bucketKeys(range, new Set(coinSeriesRows.map((r) => r.bucket)));
    const depositSeriesByCoin = coinKeys.map((k) => {
      const row = { bucket: k };
      for (const c of depositsByCoin) row[c.currency] = coinSeriesRows.find((r) => r.bucket === k && r.currency === c.currency)?.coins || 0;
      return row;
    });
    const topDepositors = all(`SELECT d.user_id, u.email, COUNT(*) AS count, SUM(d.coins_credited) AS coins FROM deposits d JOIN users u ON u.id = d.user_id
      WHERE d.status = 'credited' AND ${wd.sql} GROUP BY d.user_id, u.email ORDER BY coins DESC LIMIT 15`, wd.params);
    const recent = {
      deposits: all(`SELECT d.id, d.user_id, u.email, d.currency, d.crypto_amount, d.coins_requested, d.coins_credited, d.status, d.created_at
        FROM deposits d JOIN users u ON u.id = d.user_id WHERE ${where(range, 'd.created_at').sql} ORDER BY d.id DESC LIMIT 50`, where(range, 'd.created_at').params),
      withdrawals: all(`SELECT w.id, w.user_id, u.email, w.currency, w.coins, w.crypto_amount, w.status, w.created_at
        FROM withdrawals w JOIN users u ON u.id = w.user_id WHERE ${ww.sql} ORDER BY w.id DESC LIMIT 50`, ww.params),
    };
    return { range, deposits_by_coin: depositsByCoin, deposits_by_status: depositsByStatus, withdrawals_by_coin: withdrawalsByCoin, withdrawals_by_status: withdrawalsByStatus, series, deposit_series_by_coin: depositSeriesByCoin, top_depositors: topDepositors, recent };
  }

  function bonuses(q) {
    const range = parseRange(q);
    const wbn = where(range, 'bn.created_at');
    const byStatus = all(`SELECT bn.kind, bn.status, COUNT(*) AS count, SUM(bn.amount) AS amount, SUM(bn.wager_required) AS wager_required, SUM(bn.wagered) AS wagered
      FROM bonuses bn WHERE ${wbn.sql} GROUP BY bn.kind, bn.status ORDER BY bn.kind, bn.status`, wbn.params);
    const wt = where(range, 't.created_at');
    const flows = one(`SELECT COALESCE(SUM(CASE WHEN t.type = 'bonus' THEN t.amount END), 0) AS granted,
      COALESCE(-SUM(CASE WHEN t.type = 'bonus_forfeit' THEN t.amount END), 0) AS forfeited FROM transactions t WHERE ${wt.sql}`, wt.params);
    const totals = byStatus.reduce((a, r) => ({ count: a.count + r.count, wager_required: a.wager_required + r.wager_required, wagered: a.wagered + r.wagered }), { count: 0, wager_required: 0, wagered: 0 });
    const count = (s) => byStatus.filter((r) => r.status === s).reduce((n, r) => n + r.count, 0);
    const series = mergeSeries(range, [
      all(`SELECT ${BUCKETS[range.bucket]('t.created_at')} AS bucket, COALESCE(SUM(CASE WHEN t.type = 'bonus' THEN t.amount END), 0) AS granted,
        COALESCE(-SUM(CASE WHEN t.type = 'bonus_forfeit' THEN t.amount END), 0) AS forfeited
        FROM transactions t WHERE t.type IN ('bonus', 'bonus_forfeit') AND ${wt.sql} GROUP BY bucket`, wt.params),
    ]);
    return {
      range,
      kpis: {
        granted: flows.granted, forfeited: flows.forfeited, net_cost: flows.granted - flows.forfeited,
        count: totals.count, active: count('active'), completed: count('completed'), forfeited_count: count('forfeited'),
        completion_rate: totals.count ? count('completed') / totals.count : null,
        wager_progress: totals.wager_required ? totals.wagered / totals.wager_required : null,
      },
      by_status: byStatus,
      series,
      active: all(`SELECT bn.id, bn.user_id, u.email, bn.kind, bn.amount, bn.wager_required, bn.wagered, bn.created_at FROM bonuses bn JOIN users u ON u.id = bn.user_id
        WHERE bn.status = 'active' ORDER BY bn.wagered * 1.0 / bn.wager_required DESC LIMIT 50`),
    };
  }

  return { overview, games, game, users, user, payments, bonuses };
}

// CSV for any array of flat objects.
function toCsv(rows) {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]);
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    let s = String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n');
}

module.exports = { createStats, parseRange, toCsv };
