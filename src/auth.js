const crypto = require('node:crypto');
const { AppError } = require('./errors');
const config = require('./config');
const secrets = require('./secrets');
const { generateSecret, verifyTotp } = require('./providers/totp');

const SESSION_MS = 7 * 24 * 3600 * 1000;
const ADMIN_SESSION_MS = 12 * 3600 * 1000; // admin sessions die after 12 hours
const LOCK_AFTER = 10; // failed logins in a row
const LOCK_MS = 15 * 60 * 1000;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [, salt, hash] = stored.split(':');
  const test = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}
// Used when the email doesn't exist, so a login takes the same time either way (no account probing).
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

function ageOn(dobStr, now = new Date()) {
  const dob = new Date(dobStr + 'T00:00:00Z');
  if (Number.isNaN(dob.getTime()) || !/^\d{4}-\d{2}-\d{2}$/.test(dobStr)) throw new AppError('Date of birth must be YYYY-MM-DD');
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  return age;
}

const str = (v, name, max = 200) => {
  if (typeof v !== 'string' || !v.trim()) throw new AppError(`${name} is required`);
  if (v.length > max) throw new AppError(`${name} is too long`);
  return v.trim();
};

// One password rule everywhere: signup, password change and reset.
function checkPassword(password, email = '') {
  if (typeof password !== 'string' || !password) throw new AppError('Password is required');
  if (password.length > 128) throw new AppError('Password is too long');
  if (password.length < 10) throw new AppError('Password must be at least 10 characters');
  if (password.toLowerCase() === String(email).toLowerCase() || /^(.)\1+$/.test(password)) throw new AppError('Pick a less guessable password');
  return password;
}

function signup(db, body) {
  const email = str(body.email, 'Email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('Email is invalid');
  const password = checkPassword(typeof body.password === 'string' ? body.password : '', email);
  const dob = str(body.dateOfBirth, 'Date of birth');
  if (ageOn(dob) < config.MIN_AGE) throw new AppError(`You must be at least ${config.MIN_AGE} years old`);
  if (!body.acceptTerms) throw new AppError('You must accept the terms');
  const u = {
    first: str(body.firstName, 'First name'), last: str(body.lastName, 'Last name'),
    line1: str(body.addressLine1, 'Address'), city: str(body.city, 'City'),
    postal: str(body.postalCode, 'Postal code', 20), country: str(body.country, 'Country', 2).toUpperCase(),
  };
  if (!/^[A-Z]{2}$/.test(u.country)) throw new AppError('Country must be a 2-letter code');
  if (config.blockedCountries.includes(u.country)) throw new AppError("Sorry, we can't accept players from your country.", 451);
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new AppError('Email is already registered', 409);
  const r = db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, phone, wants_welcome_bonus)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(email, hashPassword(password), u.first, u.last, dob, u.line1, u.city, u.postal, u.country, body.phone ? String(body.phone).slice(0, 30) : null, body.welcomeBonus === false ? 0 : 1);
  return Number(r.lastInsertRowid);
}

// Returns { userId } on success. Throws 401 with mfaRequired: true when the account has 2FA and no/wrong code.
function login(db, email, password, code, meta = {}) {
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').toLowerCase().trim());
  const okPw = verifyPassword(String(password || '').slice(0, 128), user ? user.password_hash : DUMMY_HASH) && !!user;
  if (user && user.locked_until > Date.now()) {
    throw new AppError('Too many failed attempts. This account is locked for 15 minutes.', 429);
  }
  if (!okPw) {
    if (user) {
      const fails = user.failed_logins + 1;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .run(fails >= LOCK_AFTER ? 0 : fails, fails >= LOCK_AFTER ? Date.now() + LOCK_MS : 0, user.id);
    }
    throw Object.assign(new AppError('Wrong email or password', 401), { audit: { actorId: user?.id ?? null, action: 'login_failed', target: String(email || '').slice(0, 200) } });
  }
  let mfa = false;
  if (user.totp_enabled) {
    if (!code) throw Object.assign(new AppError('Enter the 6-digit code from your authenticator app', 401), { extra: { mfaRequired: true } });
    if (!checkTotp(db, user, code)) {
      const fails = user.failed_logins + 1;
      db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .run(fails >= LOCK_AFTER ? 0 : fails, fails >= LOCK_AFTER ? Date.now() + LOCK_MS : 0, user.id);
      throw Object.assign(new AppError('Wrong 2FA code', 401), { extra: { mfaRequired: true }, audit: { actorId: user.id, action: 'login_2fa_failed' } });
    }
    mfa = true;
  }
  db.prepare('UPDATE users SET failed_logins = 0, locked_until = 0 WHERE id = ?').run(user.id);
  return { userId: user.id, token: createSession(db, user.id, { ...meta, mfa }) };
}

function createSession(db, userId, { ip = null, userAgent = null, mfa = false } = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  db.prepare('DELETE FROM user_sessions WHERE expires_at < ?').run(now);
  db.prepare('INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at, mfa_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(sha256(token), userId, now, now + SESSION_MS, mfa ? now : null, ip, userAgent ? String(userAgent).slice(0, 200) : null);
  return token;
}

// Returns { user, session } or null.
function fromToken(db, token) {
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return null;
  const s = db.prepare('SELECT * FROM user_sessions WHERE token_hash = ?').get(sha256(token));
  if (!s) return null;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  const maxAge = user && user.is_admin ? ADMIN_SESSION_MS : SESSION_MS;
  if (!user || s.expires_at < Date.now() || s.created_at + maxAge < Date.now()) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(s.token_hash);
    return null;
  }
  return { user, session: s };
}
const userFromToken = (db, token) => fromToken(db, token)?.user ?? null;

function destroySession(db, token) {
  if (typeof token === 'string') db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(sha256(token));
}
// Logs out every other device (after enabling 2FA etc.).
function destroyOtherSessions(db, userId, keepToken) {
  db.prepare('DELETE FROM user_sessions WHERE user_id = ? AND token_hash != ?').run(userId, sha256(keepToken || ''));
}

// ---------------------------------------------------------------- 2FA (TOTP)
function checkTotp(db, user, code) {
  if (!user.totp_secret) return false;
  const step = verifyTotp(secrets.open(user.totp_secret), String(code || ''));
  if (step === null || step <= user.totp_last_step) return false; // wrong, or already used
  db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
  return true;
}

// Step 1: create a secret (not active until confirmed with a code).
function startTotp(db, user) {
  if (user.totp_enabled) throw new AppError('2FA is already on');
  const secret = generateSecret();
  db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = 0 WHERE id = ?').run(secrets.seal(secret), user.id);
  const label = encodeURIComponent(`FeatureSpins:${user.email}`);
  return { secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=FeatureSpins&algorithm=SHA1&digits=6&period=30` };
}
// Step 2: confirm with a code from the app. Marks this session as 2FA-verified.
function enableTotp(db, user, sessionHash, code) {
  if (user.totp_enabled) throw new AppError('2FA is already on');
  if (!checkTotp(db, user, code)) throw new AppError('That code is not right. Check the time on your phone and try again.');
  db.prepare('UPDATE users SET totp_enabled = 1 WHERE id = ?').run(user.id);
  db.prepare('UPDATE user_sessions SET mfa_at = ? WHERE token_hash = ?').run(Date.now(), sessionHash);
}
function disableTotp(db, user, password, code) {
  if (!user.totp_enabled) throw new AppError('2FA is not on');
  if (user.is_admin) throw new AppError('Admins must keep 2FA on', 403);
  if (!verifyPassword(String(password || ''), user.password_hash)) throw new AppError('Wrong password', 401);
  if (!checkTotp(db, user, code)) throw new AppError('Wrong 2FA code', 401);
  db.prepare('UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?').run(user.id);
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name, dateOfBirth: u.date_of_birth,
    address: { line1: u.address_line1, city: u.city, postalCode: u.postal_code, country: u.country },
    phone: u.phone || null, memberSince: u.created_at,
    balance: u.balance, kycStatus: u.kyc_status, isAdmin: !!u.is_admin, twoFactor: !!u.totp_enabled,
    displayCurrency: u.display_currency || 'USD',
  };
}

module.exports = {
  hashPassword, verifyPassword, checkPassword, signup, login, createSession, fromToken, userFromToken, destroySession, destroyOtherSessions, publicUser, ageOn,
  startTotp, enableTotp, disableTotp, checkTotp, sha256, SESSION_MS, ADMIN_SESSION_MS,
};
