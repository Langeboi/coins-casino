const crypto = require('node:crypto');
const { AppError } = require('./errors');
const config = require('./config');

const SESSION_MS = 7 * 24 * 3600 * 1000;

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

function signup(db, body) {
  const email = str(body.email, 'Email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError('Email is invalid');
  const password = str(body.password, 'Password');
  if (password.length < 8) throw new AppError('Password must be at least 8 characters');
  const dob = str(body.dateOfBirth, 'Date of birth');
  if (ageOn(dob) < config.MIN_AGE) throw new AppError(`You must be at least ${config.MIN_AGE} years old`);
  if (!body.acceptTerms) throw new AppError('You must accept the terms');
  const u = {
    first: str(body.firstName, 'First name'), last: str(body.lastName, 'Last name'),
    line1: str(body.addressLine1, 'Address'), city: str(body.city, 'City'),
    postal: str(body.postalCode, 'Postal code', 20), country: str(body.country, 'Country', 2).toUpperCase(),
  };
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new AppError('Email is already registered', 409);
  const r = db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, phone, wants_welcome_bonus)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(email, hashPassword(password), u.first, u.last, dob, u.line1, u.city, u.postal, u.country, body.phone ? String(body.phone).slice(0, 30) : null, body.welcomeBonus === false ? 0 : 1);
  return Number(r.lastInsertRowid);
}

function login(db, email, password) {
  const user = db.prepare('SELECT id, password_hash FROM users WHERE email = ?').get(String(email || '').toLowerCase());
  if (!user || !verifyPassword(String(password || ''), user.password_hash)) throw new AppError('Wrong email or password', 401);
  return createSession(db, user.id);
}

function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_MS);
  return token;
}

function userFromToken(db, token) {
  if (!token) return null;
  const s = db.prepare('SELECT user_id, expires_at FROM sessions WHERE token = ?').get(token);
  if (!s || s.expires_at < Date.now()) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, firstName: u.first_name, lastName: u.last_name, dateOfBirth: u.date_of_birth,
    address: { line1: u.address_line1, city: u.city, postalCode: u.postal_code, country: u.country },
    phone: u.phone || null, memberSince: u.created_at,
    balance: u.balance, kycStatus: u.kyc_status, isAdmin: !!u.is_admin,
  };
}

module.exports = { hashPassword, verifyPassword, signup, login, createSession, userFromToken, publicUser, ageOn, SESSION_MS };
