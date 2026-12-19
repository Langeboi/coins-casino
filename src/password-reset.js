// "Forgot password": a one-time link by email, valid for 30 minutes.
//
// - The request answers the same whether or not the email has an account (no account probing), and is rate limited.
// - Only a SHA-256 of the token is stored, like sessions, so a leaked database can't be used to reset anyone.
// - A token works once: it is claimed with a conditional update inside the same transaction as the password change.
// - A reset signs the account out everywhere and clears a login lock. 2FA stays on: logging in still needs the code.
const crypto = require('node:crypto');
const config = require('./config');
const { tx } = require('./db');
const { AppError } = require('./errors');

const TTL_MS = 30 * 60 * 1000;
const PER_HOUR = 3; // reset emails per account per hour
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS password_resets_user ON password_resets(user_id, created_at);
`;

function createPasswordReset(db, { auth, mailer }) {
  db.exec(SCHEMA);

  // Returns the token (for tests) or null; callers must not show the difference to the user.
  async function request(rawEmail, ip) {
    const email = String(rawEmail || '').toLowerCase().trim().slice(0, 200);
    const user = email && db.prepare('SELECT id, email, first_name, is_bot FROM users WHERE email = ?').get(email);
    if (!user || user.is_bot) return null;
    const now = Date.now();
    const token = crypto.randomBytes(32).toString('hex');
    const made = tx(db, () => {
      const recent = db.prepare('SELECT COUNT(*) AS n FROM password_resets WHERE user_id = ? AND created_at > ?').get(user.id, now - 3600_000).n;
      if (recent >= PER_HOUR) return false;
      // Only the newest link works.
      db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(user.id);
      db.prepare('INSERT INTO password_resets (token_hash, user_id, created_at, expires_at, ip) VALUES (?, ?, ?, ?, ?)').run(sha256(token), user.id, now, now + TTL_MS, ip || null);
      return true;
    });
    if (!made) return null;
    const link = `${config.PUBLIC_URL}/#/reset?token=${token}`;
    try {
      await mailer.send({
        to: user.email,
        subject: 'Reset your FeatureSpins password',
        text: `Hi ${user.first_name},\n\nSomeone (hopefully you) asked to reset the password for this account. Open this link within 30 minutes to choose a new one:\n\n${link}\n\nIf it wasn't you, ignore this email: your password stays the same.\n\nFeatureSpins`,
      });
    } catch (e) {
      console.error('password reset email failed', e.message);
      return null;
    }
    return token;
  }

  // Returns the user id whose password was changed.
  function reset(token, password) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) throw new AppError('This reset link is invalid or has expired');
    return tx(db, () => {
      const r = db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(token));
      if (!r || r.used_at || r.expires_at < Date.now()) throw new AppError('This reset link is invalid or has expired');
      const user = db.prepare('SELECT id, email FROM users WHERE id = ?').get(r.user_id);
      auth.checkPassword(password, user.email);
      const claimed = db.prepare('UPDATE password_resets SET used_at = ? WHERE token_hash = ? AND used_at IS NULL').run(Date.now(), r.token_hash);
      if (!claimed.changes) throw new AppError('This reset link is invalid or has expired');
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = 0 WHERE id = ?').run(auth.hashPassword(password), user.id);
      db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(user.id);
      return user.id;
    });
  }

  return { request, reset };
}

module.exports = { createPasswordReset };
