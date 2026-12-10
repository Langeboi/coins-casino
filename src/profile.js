// Player profile extras: avatar, lifetime stats, account settings.
const config = require('./config');
const { AppError } = require('./errors');
const { sniff } = require('./kyc');

// Built-in avatars: [icon, background]. The front end draws them; the server only stores the key.
const AVATAR_PRESETS = {
  coin: ['◎', '#f5b301'], diamond: ['◆', '#3b82f6'], spade: ['♠', '#2b2f3a'], heart: ['♥', '#e5484d'],
  club: ['♣', '#2fbf71'], star: ['★', '#a855f7'], bolt: ['⚡', '#f97316'], crown: ['♛', '#eab308'],
  rocket: ['🚀', '#0ea5e9'], dice: ['🎲', '#14b8a6'], seven: ['7', '#dc2626'], clover: ['🍀', '#16a34a'],
};

const ensureRow = (db, userId) => db.prepare('INSERT OR IGNORE INTO user_profiles (user_id) VALUES (?)').run(userId);

function avatarInfo(db, userId) {
  const p = db.prepare('SELECT avatar_preset, avatar_mime, avatar_updated_at FROM user_profiles WHERE user_id = ?').get(userId);
  if (p && p.avatar_mime) return { type: 'image', url: `/api/profile/avatar?v=${p.avatar_updated_at}` };
  return { type: 'preset', preset: (p && AVATAR_PRESETS[p.avatar_preset]) ? p.avatar_preset : 'coin' };
}

function setAvatarPreset(db, userId, preset) {
  if (!AVATAR_PRESETS[preset]) throw new AppError('Unknown avatar');
  ensureRow(db, userId);
  db.prepare('UPDATE user_profiles SET avatar_preset = ?, avatar_mime = NULL, avatar_data = NULL, avatar_updated_at = ? WHERE user_id = ?').run(preset, Date.now(), userId);
  return avatarInfo(db, userId);
}

function uploadAvatar(db, userId, file) {
  if (!file || !file.buffer?.length) throw new AppError('Choose an image');
  if (file.buffer.length > config.avatar.maxBytes) throw new AppError(`Avatar must be under ${config.avatar.maxBytes / 1024} KB`);
  const mime = sniff(file.buffer);
  if (!['image/jpeg', 'image/png'].includes(mime)) throw new AppError('Avatar must be a JPG or PNG');
  ensureRow(db, userId);
  db.prepare('UPDATE user_profiles SET avatar_mime = ?, avatar_data = ?, avatar_updated_at = ? WHERE user_id = ?').run(mime, file.buffer, Date.now(), userId);
  return avatarInfo(db, userId);
}

function readAvatar(db, userId) {
  const p = db.prepare('SELECT avatar_mime, avatar_data FROM user_profiles WHERE user_id = ?').get(userId);
  if (!p || !p.avatar_mime) throw new AppError('No avatar', 404);
  return { mime: p.avatar_mime, data: Buffer.from(p.avatar_data) };
}

function stats(db, userId) {
  const settled = "user_id = ? AND status = 'settled'";
  const t = db.prepare(`SELECT COUNT(*) AS bets, COALESCE(SUM(amount), 0) AS wagered, COALESCE(SUM(payout), 0) AS paidOut,
    COALESCE(SUM(payout > amount), 0) AS wins FROM bets WHERE ${settled}`).get(userId);
  const games = db.prepare(`SELECT game, COUNT(*) AS bets, SUM(amount) AS wagered, SUM(payout) AS paidOut, SUM(payout > amount) AS wins,
    MAX(payout - amount) AS biggestWin FROM bets WHERE ${settled} GROUP BY game ORDER BY wagered DESC`).all(userId)
    .map((g) => ({ ...g, net: g.paidOut - g.wagered, biggestWin: Math.max(0, g.biggestWin) }));
  const bw = db.prepare(`SELECT game, amount, payout, created_at FROM bets WHERE ${settled} AND payout > amount ORDER BY payout - amount DESC LIMIT 1`).get(userId);
  const bm = db.prepare(`SELECT game, amount, payout, created_at FROM bets WHERE ${settled} AND payout > 0 ORDER BY CAST(payout AS REAL) / amount DESC LIMIT 1`).get(userId);
  const dep = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(coins_credited), 0) AS total FROM deposits WHERE user_id = ? AND status = 'credited'").get(userId);
  const wd = db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(coins), 0) AS total FROM withdrawals WHERE user_id = ? AND status IN ('pending_review', 'processing', 'sent')").get(userId);
  const bon = db.prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM bonuses WHERE user_id = ?').get(userId);
  const fav = games[0] ? games[0].game : null;
  return {
    memberSince: db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId).created_at,
    bets: t.bets, wins: t.wins, winRate: t.bets ? t.wins / t.bets : 0,
    wagered: t.wagered, paidOut: t.paidOut, net: t.paidOut - t.wagered,
    biggestWin: bw ? { game: bw.game, amount: bw.amount, payout: bw.payout, profit: bw.payout - bw.amount, at: bw.created_at } : null,
    bestMultiplier: bm ? { game: bm.game, multiplier: bm.payout / bm.amount, amount: bm.amount, payout: bm.payout, at: bm.created_at } : null,
    favoriteGame: fav,
    games,
    deposits: dep, withdrawals: wd, bonusesReceived: bon.total,
  };
}

function changePassword(db, auth, userId, currentToken, body) {
  const u = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId);
  if (!auth.verifyPassword(String(body.currentPassword || ''), u.password_hash)) throw new AppError('Current password is wrong', 400);
  const next = String(body.newPassword || '');
  if (next.length < 8) throw new AppError('New password must be at least 8 characters');
  if (next.length > 200) throw new AppError('New password is too long');
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(auth.hashPassword(next), userId);
  // Sign out every other device.
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, currentToken);
}

function updateDetails(db, userId, body) {
  if (body.phone !== undefined) {
    const phone = String(body.phone || '').trim();
    if (phone && !/^[+\d][\d ()-]{4,29}$/.test(phone)) throw new AppError('Phone number looks invalid');
    db.prepare('UPDATE users SET phone = ? WHERE id = ?').run(phone || null, userId);
  }
}

const sessionCount = (db, userId) => db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND expires_at > ?').get(userId, Date.now()).n;
function logoutOthers(db, userId, currentToken) {
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, currentToken);
}

module.exports = { AVATAR_PRESETS, avatarInfo, setAvatarPreset, uploadAvatar, readAvatar, stats, changePassword, updateDetails, sessionCount, logoutOthers };
