// Referrals and affiliates.
//
// Every player has a referral code (made the first time they open the Affiliates page) and a link: /?ref=CODE.
// A player who signs up through it (or enters the code within config.referrals.lateLinkDays, before depositing)
// belongs to that referrer for life. On every bet the referred player makes, the referrer earns
//   stake x the game's house edge (config.rakeback.edge) x config.referrals.commission %
// It builds up in affiliate_earnings.available_milli (thousandths of a cent) and is claimed to the balance.
//
// Self-referral: refused for the same account, a cycle (your own referral referring you), a shared IP (sessions and
// the audit log) or a shared postal address. Even if it slips through, it can't pay: commission is a slice of the
// edge, so a player referring themselves still loses the other 90% of it.
const config = require('./config');
const ledger = require('./ledger');
const audit = require('./audit');
const { AppError } = require('./errors');

const cfg = () => config.referrals;
const DAY = 86_400_000;
const CODE_RE = /^[A-Za-z0-9_-]{4,16}$/;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

const randomCode = () => Array.from(require('node:crypto').randomBytes(8), (b) => ALPHABET[b % ALPHABET.length]).join('');

function codeFor(db, userId) {
  const row = db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(userId);
  if (row) return row.code;
  for (;;) {
    const code = randomCode();
    const r = db.prepare('INSERT INTO referral_codes (user_id, code) VALUES (?, ?) ON CONFLICT DO NOTHING').run(userId, code);
    if (r.changes) return code;
    const mine = db.prepare('SELECT code FROM referral_codes WHERE user_id = ?').get(userId);
    if (mine) return mine.code;
  }
}

function setCode(db, userId, raw) {
  const code = String(raw || '').trim();
  if (!CODE_RE.test(code)) throw new AppError('Codes are 4 to 16 letters, numbers, - or _');
  const taken = db.prepare('SELECT user_id FROM referral_codes WHERE code = ?').get(code);
  if (taken && taken.user_id !== userId) throw new AppError('That code is taken', 409);
  db.prepare(`INSERT INTO referral_codes (user_id, code) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET code = excluded.code`).run(userId, code);
  return { code };
}

const ipsOf = (db, userId) => new Set([
  ...db.prepare('SELECT DISTINCT ip FROM user_sessions WHERE user_id = ? AND ip IS NOT NULL').all(userId).map((r) => r.ip),
  ...db.prepare('SELECT DISTINCT ip FROM audit_log WHERE actor_id = ? AND ip IS NOT NULL').all(userId).map((r) => r.ip),
]);
const addressKey = (u) => [u.address_line1, u.postal_code, u.country].map((x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '')).join('|');

// Why referredId can't use referrerId's code, or null if it can.
function blockReason(db, referredId, referrerId, ip) {
  if (referredId === referrerId) return 'You can\'t use your own code';
  if (db.prepare('SELECT 1 FROM referrals WHERE referred_id = ?').get(referredId)) return 'Your account already has a referrer';
  if (db.prepare('SELECT 1 FROM referrals WHERE referred_id = ? AND referrer_id = ?').get(referrerId, referredId)) return 'You referred this player';
  const [a, b] = [referredId, referrerId].map((id) => db.prepare('SELECT address_line1, postal_code, country FROM users WHERE id = ?').get(id));
  if (cfg().blockSameAddress && addressKey(a) === addressKey(b)) return 'self';
  if (cfg().blockSameIp) {
    const theirs = ipsOf(db, referrerId);
    const mine = ipsOf(db, referredId);
    if (ip) mine.add(ip);
    for (const x of mine) if (theirs.has(x)) return 'self';
  }
  return null;
}

// Link a player to the owner of `code`. late: entered after signup (account age and no-deposit rules apply).
// Throws on any refusal; the caller decides whether that blocks anything.
function link(db, referredId, rawCode, { ip = null, late = false } = {}) {
  const code = String(rawCode || '').trim();
  if (!code) throw new AppError('Enter a referral code');
  const owner = db.prepare('SELECT user_id FROM referral_codes WHERE code = ?').get(code);
  if (!owner) throw new AppError('Referral code not found', 404);
  if (late) {
    const u = db.prepare('SELECT created_at FROM users WHERE id = ?').get(referredId);
    if (Date.now() - Date.parse(u.created_at.replace(' ', 'T') + 'Z') > cfg().lateLinkDays * DAY) throw new AppError(`Referral codes can only be added in the first ${cfg().lateLinkDays} days`);
    if (db.prepare('SELECT 1 FROM deposits WHERE user_id = ? AND coins_credited > 0').get(referredId)) throw new AppError('Referral codes can only be added before your first deposit');
  }
  const why = blockReason(db, referredId, owner.user_id, ip);
  if (why) {
    audit.log(db, { actorId: referredId, action: 'referral_refused', target: `user:${owner.user_id}`, ip, details: { reason: why } });
    throw new AppError(why === 'self' ? 'This code can\'t be used from your account' : why, 403);
  }
  db.prepare('INSERT INTO referrals (referred_id, referrer_id) VALUES (?, ?)').run(referredId, owner.user_id);
  audit.log(db, { actorId: referredId, action: 'referral_linked', target: `user:${owner.user_id}`, ip });
  return { referrer: displayName(db, owner.user_id) };
}

// Inside every bet transaction (called from vip.onWager).
function onWager(db, userId, amount, game) {
  if (!(amount > 0)) return;
  const r = db.prepare('SELECT referrer_id FROM referrals WHERE referred_id = ?').get(userId);
  if (!r) return;
  const milli = Math.floor((amount * 1000 * (config.rakeback.edge[game] ?? 0) * cfg().commission) / 100);
  db.prepare('UPDATE referrals SET wagered = wagered + ?, commission_milli = commission_milli + ? WHERE referred_id = ?').run(amount, milli, userId);
  if (milli > 0) db.prepare(`INSERT INTO affiliate_earnings (user_id, available_milli) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET available_milli = available_milli + excluded.available_milli`).run(r.referrer_id, milli);
}

function displayName(db, userId) {
  const u = db.prepare('SELECT first_name, last_name FROM users WHERE id = ?').get(userId);
  return `${u.first_name}${u.last_name ? ` ${u.last_name[0].toUpperCase()}.` : ''}`;
}

function status(db, userId) {
  const code = codeFor(db, userId);
  const e = db.prepare('SELECT available_milli, claimed FROM affiliate_earnings WHERE user_id = ?').get(userId) || { available_milli: 0, claimed: 0 };
  const list = db.prepare(`SELECT r.referred_id, r.wagered, r.commission_milli, r.created_at, u.first_name, u.last_name,
      EXISTS (SELECT 1 FROM deposits d WHERE d.user_id = r.referred_id AND d.coins_credited > 0) AS deposited,
      (SELECT MAX(b.created_at) FROM bets b WHERE b.user_id = r.referred_id) AS last_bet
    FROM referrals r JOIN users u ON u.id = r.referred_id WHERE r.referrer_id = ? ORDER BY r.created_at DESC, r.referred_id DESC`).all(userId);
  const since = (days) => new Date(Date.now() - days * DAY).toISOString().replace('T', ' ').slice(0, 19);
  const active30 = since(30);
  const mine = db.prepare('SELECT referrer_id, created_at FROM referrals WHERE referred_id = ?').get(userId);
  const me = db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId);
  const canAddCode = !mine && Date.now() - Date.parse(me.created_at.replace(' ', 'T') + 'Z') <= cfg().lateLinkDays * DAY
    && !db.prepare('SELECT 1 FROM deposits WHERE user_id = ? AND coins_credited > 0').get(userId);
  return {
    code,
    commission: cfg().commission,
    perHundred: (100 * config.rakeback.edge.roulette * cfg().commission) / 100, // Coins per 100 Coins a referral wagers on a 6% game
    available: Math.floor(e.available_milli / 1000),
    claimed: e.claimed,
    earned: Math.floor(list.reduce((s, r) => s + r.commission_milli, 0) / 1000),
    minClaim: cfg().minClaim,
    referrals: list.length,
    depositors: list.filter((r) => r.deposited).length,
    active: list.filter((r) => r.last_bet && r.last_bet >= active30).length,
    wagered: list.reduce((s, r) => s + r.wagered, 0),
    list: list.slice(0, 100).map((r) => ({
      name: `${r.first_name}${r.last_name ? ` ${r.last_name[0].toUpperCase()}.` : ''}`, joined: r.created_at, deposited: !!r.deposited,
      lastBet: r.last_bet, wagered: r.wagered, commission: Math.floor(r.commission_milli / 1000),
    })),
    referredBy: mine ? { name: displayName(db, mine.referrer_id), since: mine.created_at } : null,
    canAddCode,
    lateLinkDays: cfg().lateLinkDays,
  };
}

function claim(db, userId) {
  const e = db.prepare('SELECT available_milli FROM affiliate_earnings WHERE user_id = ?').get(userId);
  const cents = Math.floor((e?.available_milli || 0) / 1000);
  if (cents < cfg().minClaim) throw new AppError('No commission to claim yet. It builds up as your referrals play.');
  db.prepare('UPDATE affiliate_earnings SET available_milli = available_milli - ?, claimed = claimed + ? WHERE user_id = ?').run(cents * 1000, cents, userId);
  const balance = ledger.post(db, userId, 'affiliate', cents, 'affiliate');
  return { claimed: cents, balance };
}

module.exports = { codeFor, setCode, link, blockReason, onWager, status, claim, CODE_RE };
