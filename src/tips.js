// Players gift Coins to each other through the chat.
//
// A tip moves Coins with two ledger rows (tip_sent / tip_received) inside one transaction, so it can never
// create Coins, never overdraw, and both players see it in their balance history.
//
// Rules (config.tips):
//   - the sender must be KYC verified and at least config.tips.minLevel, so fresh or throwaway accounts can't
//     be used to move Coins around
//   - only withdrawable Coins can be tipped: not while a bonus is active, so bonus Coins can't be passed to a
//     second account to skip the wagering requirement
//   - min / max per tip, a rolling 24 hour cap, a cooldown and an hourly count per sender
//   - no tipping while muted, on a break or self-excluded, and no tipping someone who is on a break or excluded
//   - you can't tip yourself
//   - a received tip counts as a deposit for the 3x deposit wagering rule (src/turnover.js), so
//     deposit -> tip a second account -> withdraw can't skip the early-withdrawal fee
const config = require('./config');
const ledger = require('./ledger');
const bonus = require('./bonus');
const limits = require('./limits');
const vip = require('./vip');
const turnover = require('./turnover');
const { tx } = require('./db');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tips (
  id INTEGER PRIMARY KEY,
  from_user INTEGER NOT NULL REFERENCES users(id),
  to_user INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tips_from ON tips(from_user, created_at);
CREATE INDEX IF NOT EXISTS tips_to ON tips(to_user, created_at);
`;

const DAY = 86_400_000;
const displayName = (u) => `${u.first_name}${u.last_name ? ` ${u.last_name[0].toUpperCase()}.` : ''}`;
const fmt = (cents) => (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function createTips(db, chat, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA);
  const c = () => config.tips;

  // Who is being tipped: a chat message id (the Tip button) or a display name (/tip Ann T. 5).
  // Names aren't unique, so a name only works if exactly one recent chatter has it.
  function recipient({ messageId, name }) {
    if (messageId !== undefined && messageId !== null) {
      const m = db.prepare("SELECT user_id FROM chat_messages WHERE id = ? AND kind = 'user' AND deleted_by IS NULL").get(Number(messageId));
      if (!m?.user_id) throw new AppError('That message is gone', 404);
      return m.user_id;
    }
    const n = String(name ?? '').replace(/^@/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!n) throw new AppError('Who do you want to tip? Use /tip Name Amount or click their name in chat');
    const ids = db.prepare(`SELECT DISTINCT user_id FROM (SELECT user_id, name FROM chat_messages WHERE kind = 'user' AND deleted_by IS NULL
      ORDER BY id DESC LIMIT 500) WHERE lower(name) = ?`).all(n).map((r) => r.user_id);
    if (!ids.length) throw new AppError(`Nobody called "${name}" has chatted recently`, 404);
    if (ids.length > 1) throw new AppError(`More than one player is called "${name}". Click their name in chat to tip them.`, 409);
    return ids[0];
  }

  function send(sender, body = {}) {
    const t = c();
    if (!t.enabled) throw new AppError('Tipping is turned off', 403);
    const amount = Math.round(Number(body.amount) * 100);
    if (!Number.isSafeInteger(amount) || amount < t.minCoins) throw new AppError(`The smallest tip is ${fmt(t.minCoins)} Coins`);
    if (amount > t.maxCoins) throw new AppError(`The largest tip is ${fmt(t.maxCoins)} Coins`);
    const toId = recipient(body);
    if (toId === sender.id) throw new AppError("You can't tip yourself");

    if (chat.mutedUntil(sender.id)) throw new AppError("You can't tip while muted in chat", 403);
    limits.assertNotExcluded(db, sender.id, 'tip');
    const me = db.prepare('SELECT kyc_status FROM users WHERE id = ?').get(sender.id);
    if (t.requireKyc && me.kyc_status !== 'approved') throw new AppError('Verify your identity (KYC) before tipping', 403);
    const wagered = db.prepare('SELECT wagered FROM user_vip WHERE user_id = ?').get(sender.id)?.wagered || 0;
    if (vip.levelFor(wagered) < t.minLevel) throw new AppError(`Reach level ${t.minLevel} to unlock tipping`, 403);
    const to = db.prepare('SELECT id, first_name, last_name FROM users WHERE id = ?').get(toId);
    if (!to) throw new AppError('Player not found', 404);
    if (limits.activeExclusion(db, toId, now())) throw new AppError("That player can't receive tips right now", 403);

    const last = db.prepare('SELECT created_at FROM tips WHERE from_user = ? ORDER BY id DESC LIMIT 1').get(sender.id);
    if (last && now() - last.created_at < t.cooldownMs) throw new AppError(`Wait ${Math.ceil((t.cooldownMs - (now() - last.created_at)) / 1000)} s before tipping again`, 429);
    const hour = db.prepare('SELECT COUNT(*) AS n FROM tips WHERE from_user = ? AND created_at > ?').get(sender.id, now() - 3_600_000).n;
    if (hour >= t.perHour) throw new AppError('You have sent a lot of tips this hour. Try again later.', 429);

    const out = tx(db, () => {
      // Inside the transaction so two tips at once can't both slip under the cap or past the bonus check.
      if (bonus.active(db, sender.id)) throw new AppError('Bonus Coins can\'t be tipped. Finish the wagering or forfeit your bonus first.', 403);
      const day = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM tips WHERE from_user = ? AND created_at > ?').get(sender.id, now() - DAY).s;
      if (day + amount > t.dailyMaxCoins) {
        throw new AppError(`You can tip up to ${fmt(t.dailyMaxCoins)} Coins a day. ${fmt(Math.max(0, t.dailyMaxCoins - day))} left today.`);
      }
      const id = Number(db.prepare('INSERT INTO tips (from_user, to_user, amount, created_at) VALUES (?, ?, ?, ?)').run(sender.id, toId, amount, now()).lastInsertRowid);
      const balance = ledger.post(db, sender.id, 'tip_sent', -amount, `tip:${id}`);
      const toAfter = ledger.post(db, toId, 'tip_received', amount, `tip:${id}`);
      turnover.onDeposit(db, toId, amount, toAfter - amount);
      return { id, amount, balance };
    });

    const from = displayName(sender), toName = displayName(to);
    if (amount >= t.announceMinCoins) {
      try { chat.postAs({ kind: 'system', name: 'Tips', text: `${from} tipped ${toName} ${fmt(amount)} Coins` }); } catch (e) { console.error('tip announce failed', e); }
    }
    return { ...out, to: toName };
  }

  // Who the other side of each tip in a balance history was, so the wallet can say "Tip to Ann T.".
  function describe(transactions) {
    const ids = transactions.filter((x) => x.type === 'tip_sent' || x.type === 'tip_received').map((x) => Number(String(x.ref).slice(4)));
    if (!ids.length) return transactions;
    const rows = db.prepare(`SELECT t.id, f.first_name AS ff, f.last_name AS fl, r.first_name AS rf, r.last_name AS rl FROM tips t
      JOIN users f ON f.id = t.from_user JOIN users r ON r.id = t.to_user WHERE t.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const by = new Map(rows.map((r) => [r.id, r]));
    return transactions.map((x) => {
      const r = (x.type === 'tip_sent' || x.type === 'tip_received') && by.get(Number(String(x.ref).slice(4)));
      if (!r) return x;
      return { ...x, counterpart: x.type === 'tip_sent' ? displayName({ first_name: r.rf, last_name: r.rl }) : displayName({ first_name: r.ff, last_name: r.fl }) };
    });
  }

  return { send, describe };
}

module.exports = { createTips };
