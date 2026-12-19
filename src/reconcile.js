// Payment reconciliation: every deposit and withdrawal must agree with the ledger, to the cent.
//
//   credited deposit         exactly one 'deposit' ledger row (ref deposit:<id>) for coins_credited, same player
//   any other deposit        no ledger row at all
//   every 'deposit' row      belongs to a credited deposit of the same player
//   withdrawal               its 'withdrawal' + 'withdrawal_fee' rows add up to -coins
//   failed / rejected / cancelled withdrawal   one refund of +coins; every other status: no refund
//
// ledger.audit() proves balances equal their ledger; this proves the ledger equals the payments. Together they mean
// no Coin was credited without a deposit behind it and no withdrawal was refunded and paid. Runs at start-up and on
// the Admin page. Payments created before the last coin-rate change are skipped (their amounts were rescaled after
// the ledger rows were written).
const { moneyIndexProblems } = require('./db');

function reconcile(db, { limit = 100 } = {}) {
  const cutoff = db.prepare("SELECT MAX(created_at) AS c FROM transactions WHERE type = 'rate_change'").get()?.c || '0000-00-00 00:00:00';
  const problems = [];
  const add = (rows, kind, issue) => { for (const r of rows) if (problems.length < limit) problems.push({ kind, issue, ...r }); };

  add(db.prepare(`SELECT d.id, d.user_id AS "userId", d.status, d.coins_credited AS expected, COUNT(t.id) AS n, COALESCE(SUM(t.amount), 0) AS ledger
    FROM deposits d LEFT JOIN transactions t ON t.type = 'deposit' AND t.ref = 'deposit:' || d.id AND t.user_id = d.user_id
    WHERE d.status = 'credited' AND d.created_at >= ? GROUP BY d.id
    HAVING COUNT(t.id) != 1 OR COALESCE(SUM(t.amount), 0) != d.coins_credited`).all(cutoff), 'deposit', 'credited deposit does not match its ledger row');

  add(db.prepare(`SELECT t.id AS "txId", t.user_id AS "userId", t.ref, t.amount AS ledger FROM transactions t
    WHERE t.type = 'deposit' AND t.created_at >= ?
      AND NOT EXISTS (SELECT 1 FROM deposits d WHERE t.ref = 'deposit:' || d.id AND d.user_id = t.user_id AND d.status = 'credited')`).all(cutoff),
  'deposit', 'ledger deposit row without a credited deposit');

  const debit = "COALESCE(SUM(CASE WHEN t.type IN ('withdrawal', 'withdrawal_fee') THEN t.amount ELSE 0 END), 0)";
  const refund = "COALESCE(SUM(CASE WHEN t.type = 'withdrawal_refund' THEN t.amount ELSE 0 END), 0)";
  const refundDue = "CASE WHEN w.status IN ('failed', 'rejected', 'cancelled') THEN w.coins ELSE 0 END";
  add(db.prepare(`SELECT w.id, w.user_id AS "userId", w.status, w.coins, ${debit} AS debited, ${refund} AS refunded
    FROM withdrawals w LEFT JOIN transactions t ON t.ref = 'withdrawal:' || w.id AND t.user_id = w.user_id
    WHERE w.created_at >= ? GROUP BY w.id
    HAVING ${debit} != -w.coins OR ${refund} != ${refundDue}`).all(cutoff), 'withdrawal', 'withdrawal does not match its ledger rows');

  for (const p of moneyIndexProblems) if (problems.length < limit) problems.push({ kind: 'ledger', issue: `duplicate ledger rows block ${p.index}`, error: p.error });
  return { ok: problems.length === 0, since: cutoff === '0000-00-00 00:00:00' ? null : cutoff, problems };
}

module.exports = { reconcile };
