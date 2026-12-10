const { AppError } = require('./errors');

// Must be called inside a db transaction. amount is signed cents.
function post(db, userId, type, amount, ref = null) {
  if (!Number.isInteger(amount)) throw new Error('ledger amount must be integer cents');
  const user = db.prepare('SELECT balance FROM users WHERE id = ?').get(userId);
  if (!user) throw new AppError('User not found', 404);
  const next = user.balance + amount;
  if (next < 0) throw new AppError('Insufficient balance');
  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(next, userId);
  db.prepare('INSERT INTO transactions (user_id, type, amount, balance_after, ref) VALUES (?, ?, ?, ?, ?)')
    .run(userId, type, amount, next, ref);
  return next;
}

function balance(db, userId) {
  return db.prepare('SELECT balance FROM users WHERE id = ?').get(userId).balance;
}

function history(db, userId, limit = 50) {
  return db.prepare('SELECT id, type, amount, balance_after, ref, created_at FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(userId, limit);
}

module.exports = { post, balance, history };
