// Promo codes. Admins make them on the Admin page; players type them on the Rewards page.
//
// Each code pays a fixed amount, as a bonus with its own wagering (45x by default) or as cash (counts as a deposit
// for the 3x rule), see rewards.grant(). A code can limit total uses, expire, need a level, KYC or a past deposit.
// Every player can use a code once, and only one account per IP address (alt-account guard).
// The use counter is raised with a conditional update, so a code with N uses left can't be redeemed N+1 times.
const config = require('./config');
const rewards = require('./rewards');
const { tx } = require('./db');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS promo_codes (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE COLLATE NOCASE,
  amount INTEGER NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL DEFAULT 'bonus', -- bonus | cash
  wager_multiplier INTEGER NOT NULL DEFAULT 45,
  max_uses INTEGER NOT NULL DEFAULT 0, -- 0 = no limit
  uses INTEGER NOT NULL DEFAULT 0,
  min_level INTEGER NOT NULL DEFAULT 0,
  require_kyc INTEGER NOT NULL DEFAULT 0,
  require_deposit INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER, -- ms epoch, NULL = never
  active INTEGER NOT NULL DEFAULT 1,
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at INTEGER NOT NULL
);
`;

const CODE = /^[A-Z0-9_-]{3,32}$/;

function createPromos(db, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA);

  function create(adminId, body = {}) {
    const code = String(body.code || '').trim().toUpperCase();
    if (!CODE.test(code)) throw new AppError('Code: 3-32 letters, digits, - or _');
    const amount = Math.round(Number(body.amount) * 100);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 120_000_00) throw new AppError('Amount: 0.01-120,000 Coins');
    const mode = body.mode || config.promos.defaultMode;
    if (mode !== 'bonus' && mode !== 'cash') throw new AppError('Mode must be bonus or cash');
    const mult = body.wagerMultiplier === undefined || body.wagerMultiplier === '' ? config.promos.defaultWagerMultiplier : Number(body.wagerMultiplier);
    if (!Number.isInteger(mult) || mult < 1 || mult > 200) throw new AppError('Wagering: 1-200x');
    const maxUses = body.maxUses === undefined || body.maxUses === '' ? 0 : Number(body.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 0 || maxUses > 1_000_000) throw new AppError('Max uses: 0 (no limit) to 1,000,000');
    const minLevel = Number(body.minLevel || 0);
    if (!Number.isInteger(minLevel) || minLevel < 0 || minLevel > 100_000) throw new AppError('Min level: a whole number');
    let expiresAt = null;
    if (body.expiresAt) {
      expiresAt = typeof body.expiresAt === 'number' ? body.expiresAt : Date.parse(String(body.expiresAt).length <= 10 ? `${body.expiresAt}T23:59:59Z` : body.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= now()) throw new AppError('Expiry must be in the future');
    }
    // A big cash code is real money anyone can withdraw after 3x: ask for a deposit by default.
    const requireDeposit = body.requireDeposit === undefined ? 1 : body.requireDeposit ? 1 : 0;
    try {
      const id = Number(db.prepare(`INSERT INTO promo_codes (code, amount, mode, wager_multiplier, max_uses, min_level, require_kyc, require_deposit, expires_at, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, amount, mode, mult, maxUses, minLevel, body.requireKyc ? 1 : 0, requireDeposit, expiresAt,
        String(body.note || '').slice(0, 200) || null, adminId, now()).lastInsertRowid);
      return get(id);
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new AppError('That code already exists', 409);
      throw e;
    }
  }

  const get = (id) => db.prepare('SELECT * FROM promo_codes WHERE id = ?').get(id);

  function setActive(id, active) {
    const r = db.prepare('UPDATE promo_codes SET active = ? WHERE id = ?').run(active ? 1 : 0, Number(id));
    if (!r.changes) throw new AppError('Code not found', 404);
    return get(Number(id));
  }

  function list() {
    return db.prepare('SELECT p.*, u.email AS created_by_email FROM promo_codes p LEFT JOIN users u ON u.id = p.created_by ORDER BY p.id DESC LIMIT 200').all();
  }

  function redeem(user, rawCode, ip) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!CODE.test(code)) throw new AppError('That code is not valid', 404);
    const p = db.prepare('SELECT * FROM promo_codes WHERE code = ?').get(code);
    if (!p || !p.active) throw new AppError('That code is not valid', 404);
    if (p.expires_at && now() > p.expires_at) throw new AppError('That code has expired', 410);
    if (rewards.claimed(db, user.id, 'promo', p.id)) throw new AppError("You've already used this code", 409);
    rewards.assertEligible(db, user.id, { minLevel: p.min_level, requireKyc: !!p.require_kyc, requireDeposit: !!p.require_deposit, what: 'use this code', now: now() });
    const out = tx(db, () => {
      rewards.assertNoAltClaim(db, user.id, 'promo', p.id, ip);
      const u = db.prepare('UPDATE promo_codes SET uses = uses + 1 WHERE id = ? AND active = 1 AND (max_uses = 0 OR uses < max_uses)').run(p.id);
      if (!u.changes) throw new AppError('This code has been used up', 410);
      if (!rewards.recordClaim(db, user.id, { kind: 'promo', period: p.id, ip, amount: p.amount, detail: { code: p.code }, now: now() })) {
        throw new AppError("You've already used this code", 409);
      }
      const balance = rewards.grant(db, user.id, { source: 'promo', amount: p.amount, ref: p.code, mode: p.mode, wagerMultiplier: p.wager_multiplier });
      return { code: p.code, amount: p.amount, mode: p.mode, wagerMultiplier: p.mode === 'bonus' ? p.wager_multiplier : null, balance };
    });
    return out;
  }

  return { create, setActive, list, redeem };
}

module.exports = { createPromos };
