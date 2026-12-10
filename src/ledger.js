const { AppError } = require('./errors');

// The ONLY place balances change. Must be called inside a db transaction (tx). amount is signed cents.
// The balance update is a single conditional statement, so it can never go below zero or lose a concurrent write.
function post(db, userId, type, amount, ref = null) {
  if (!Number.isSafeInteger(amount) || amount === 0) throw new Error('ledger amount must be non-zero integer cents');
  if (!db.isTransaction) throw new Error('ledger.post must run inside a transaction');
  const row = db.prepare('UPDATE users SET balance = balance + ? WHERE id = ? AND balance + ? >= 0 RETURNING balance').get(amount, userId, amount);
  if (!row) {
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(userId)) throw new AppError('User not found', 404);
    throw new AppError('Insufficient balance');
  }
  db.prepare('INSERT INTO transactions (user_id, type, amount, balance_after, ref) VALUES (?, ?, ?, ?, ?)')
    .run(userId, type, amount, row.balance, ref);
  return row.balance;
}

// Every user's balance must equal the sum of their ledger rows. Anything else means someone edited the
// database directly (or a bug). Checked at startup and from the admin page.
function audit(db) {
  const bad = db.prepare(`SELECT u.id, u.email, u.balance, COALESCE(SUM(t.amount), 0) AS ledger
    FROM users u LEFT JOIN transactions t ON t.user_id = u.id GROUP BY u.id HAVING u.balance != COALESCE(SUM(t.amount), 0)`).all();
  return { ok: bad.length === 0, mismatches: bad };
}

function balance(db, userId) {
  return db.prepare('SELECT balance FROM users WHERE id = ?').get(userId).balance;
}

function history(db, userId, limit = 50) {
  return db.prepare('SELECT id, type, amount, balance_after, ref, created_at FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, limit);
}

module.exports = { post, balance, history, audit };
