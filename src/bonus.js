const config = require('./config');
const ledger = require('./ledger');
const { AppError } = require('./errors');

const active = (db, userId) => db.prepare("SELECT * FROM bonuses WHERE user_id = ? AND status = 'active'").get(userId);

// Call inside the deposit transaction. Grants the welcome bonus on the user's first qualifying deposit.
function onDeposit(db, userId, coins) {
  const c = config.welcomeBonus;
  const user = db.prepare('SELECT wants_welcome_bonus FROM users WHERE id = ?').get(userId);
  const already = db.prepare("SELECT 1 FROM bonuses WHERE user_id = ? AND kind = 'welcome'").get(userId);
  const deposits = db.prepare("SELECT COUNT(*) AS n FROM deposits WHERE user_id = ? AND status = 'credited'").get(userId).n;
  if (!user.wants_welcome_bonus || already || deposits !== 1 || coins < c.minDeposit) return null;
  const amount = Math.min(Math.floor((coins * c.matchPercent) / 100), c.maxBonus);
  const wagerRequired = amount * c.wagerMultiplier;
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required) VALUES (?, 'welcome', ?, ?)").run(userId, amount, wagerRequired);
  ledger.post(db, userId, 'bonus', amount, 'welcome');
  return { amount, wagerRequired };
}

// Call inside every bet transaction.
function checkBet(db, userId, amount) {
  const b = active(db, userId);
  if (b && amount > config.welcomeBonus.maxBetWhileActive) {
    throw new AppError(`Max bet is ${config.welcomeBonus.maxBetWhileActive / 100} Coins while a bonus is active`);
  }
}
function onWager(db, userId, amount, game) {
  const b = active(db, userId);
  if (!b) return;
  const weight = config.welcomeBonus.wagerContribution?.[game] ?? 1;
  amount = Math.floor(amount * weight);
  const wagered = Math.min(b.wagered + amount, b.wager_required);
  db.prepare('UPDATE bonuses SET wagered = ?, status = ? WHERE id = ?').run(wagered, wagered >= b.wager_required ? 'completed' : 'active', b.id);
}

// Forfeit removes the bonus amount (or whatever is left of the balance) so the rest can be withdrawn.
function forfeit(db, userId) {
  const b = active(db, userId);
  if (!b) throw new AppError('No active bonus');
  const take = Math.min(b.amount, ledger.balance(db, userId));
  if (take > 0) ledger.post(db, userId, 'bonus_forfeit', -take, `bonus:${b.id}`);
  db.prepare("UPDATE bonuses SET status = 'forfeited' WHERE id = ?").run(b.id);
  return { removed: take };
}

function status(db, userId) {
  const b = active(db, userId);
  const c = config.welcomeBonus;
  return {
    offer: { matchPercent: c.matchPercent, maxBonus: c.maxBonus, minDeposit: c.minDeposit, wagerMultiplier: c.wagerMultiplier, maxBetWhileActive: c.maxBetWhileActive },
    active: b ? { id: b.id, amount: b.amount, wagerRequired: b.wager_required, wagered: b.wagered } : null,
    history: db.prepare('SELECT id, kind, amount, wager_required, wagered, status, created_at FROM bonuses WHERE user_id = ? ORDER BY id DESC').all(userId),
  };
}

module.exports = { onDeposit, checkBet, onWager, forfeit, status, active };
