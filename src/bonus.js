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

// Where the user stands with the welcome offer: claimed | eligible | opted_out | expired (already deposited without it).
function welcomeState(db, userId) {
  if (db.prepare("SELECT 1 FROM bonuses WHERE user_id = ? AND kind = 'welcome'").get(userId)) return 'claimed';
  const deposited = db.prepare("SELECT 1 FROM deposits WHERE user_id = ? AND status = 'credited'").get(userId);
  if (deposited) return 'expired';
  return db.prepare('SELECT wants_welcome_bonus FROM users WHERE id = ?').get(userId).wants_welcome_bonus ? 'eligible' : 'opted_out';
}

// Opt in or out of the welcome bonus. Only possible before the first deposit is credited.
function setWelcomeOptIn(db, userId, optIn) {
  const s = welcomeState(db, userId);
  if (s === 'claimed' || s === 'expired') throw new AppError('The welcome bonus only applies to your first deposit, which is already made');
  db.prepare('UPDATE users SET wants_welcome_bonus = ? WHERE id = ?').run(optIn ? 1 : 0, userId);
  return { welcome: welcomeState(db, userId) };
}

function status(db, userId) {
  const b = active(db, userId);
  const c = config.welcomeBonus;
  return {
    offer: { matchPercent: c.matchPercent, maxBonus: c.maxBonus, minDeposit: c.minDeposit, wagerMultiplier: c.wagerMultiplier, maxBetWhileActive: c.maxBetWhileActive },
    welcome: welcomeState(db, userId),
    active: b ? { id: b.id, amount: b.amount, wagerRequired: b.wager_required, wagered: b.wagered } : null,
    history: db.prepare('SELECT id, kind, amount, wager_required, wagered, status, created_at FROM bonuses WHERE user_id = ? ORDER BY id DESC').all(userId),
  };
}

module.exports = { onDeposit, checkBet, onWager, forfeit, status, active, setWelcomeOptIn, welcomeState };
