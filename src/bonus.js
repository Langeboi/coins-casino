const config = require('./config');
const ledger = require('./ledger');
const { AppError } = require('./errors');

// Deposit bonuses: the 1st, 2nd and 3rd credited deposits each get a match (config.welcomeBonus.depositMatches,
// 100% / 50% / 75%), each wagered 45x before it turns into normal Coins. More than one bonus can be active at
// once (a second deposit before the first bonus is cleared); bets clear them oldest first, and withdrawals stay
// locked until every one is completed or forfeited.
const KINDS = ['welcome', 'deposit_2', 'deposit_3'];
const NAMES = {
  welcome: 'Welcome bonus (1st deposit)', deposit_2: '2nd deposit bonus', deposit_3: '3rd deposit bonus',
  // Free rewards paid as a bonus (src/rewards.js, mode 'bonus')
  promo: 'Promo code', rain: 'Chat rain', race: 'Race prize', reload_daily: 'Daily reload', reload_weekly: 'Weekly reload', daily_case: 'Daily case', achievement: 'Achievement',
};

const allActive = (db, userId) => db.prepare("SELECT * FROM bonuses WHERE user_id = ? AND status = 'active' ORDER BY id").all(userId);
const active = (db, userId) => db.prepare("SELECT * FROM bonuses WHERE user_id = ? AND status = 'active' ORDER BY id LIMIT 1").get(userId);
const creditedDeposits = (db, userId) => db.prepare("SELECT COUNT(*) AS n FROM deposits WHERE user_id = ? AND status = 'credited'").get(userId).n;

function offers() {
  const c = config.welcomeBonus;
  return (c.depositMatches || [c.matchPercent]).map((matchPercent, i) => ({
    deposit: i + 1, kind: KINDS[i] || `deposit_${i + 1}`, matchPercent, maxBonus: c.maxBonus, minDeposit: c.minDeposit, wagerMultiplier: c.wagerMultiplier,
  }));
}

// Call inside the deposit transaction, after the deposit row is marked credited. The Nth credited deposit gets the
// Nth offer if it is big enough and the player has bonuses turned on. A deposit that doesn't qualify uses up its slot.
function onDeposit(db, userId, coins) {
  const c = config.welcomeBonus;
  const n = creditedDeposits(db, userId);
  const offer = offers()[n - 1];
  if (!offer) return null;
  const user = db.prepare('SELECT wants_welcome_bonus FROM users WHERE id = ?').get(userId);
  const already = db.prepare('SELECT 1 FROM bonuses WHERE user_id = ? AND kind = ?').get(userId, offer.kind);
  if (!user.wants_welcome_bonus || already || coins < c.minDeposit) return null;
  const amount = Math.min(Math.floor((coins * offer.matchPercent) / 100), c.maxBonus);
  if (amount <= 0) return null;
  const wagerRequired = amount * c.wagerMultiplier;
  db.prepare('INSERT INTO bonuses (user_id, kind, amount, wager_required) VALUES (?, ?, ?, ?)').run(userId, offer.kind, amount, wagerRequired);
  ledger.post(db, userId, 'bonus', amount, offer.kind);
  return { kind: offer.kind, matchPercent: offer.matchPercent, amount, wagerRequired };
}

// Call inside every bet transaction.
function checkBet(db, userId, amount) {
  const b = active(db, userId);
  if (b && amount > config.welcomeBonus.maxBetWhileActive) {
    throw new AppError(`Max bet is ${config.welcomeBonus.maxBetWhileActive / 100} Coins while a bonus is active`);
  }
}
// Counts a stake towards active bonuses, oldest first; anything over one bonus's requirement rolls into the next.
function onWager(db, userId, amount, game) {
  const list = allActive(db, userId);
  if (!list.length) return;
  const weight = config.welcomeBonus.wagerContribution?.[game] ?? 1;
  let left = Math.floor(amount * weight);
  for (const b of list) {
    if (left <= 0) break;
    const add = Math.min(left, b.wager_required - b.wagered);
    left -= add;
    const wagered = b.wagered + add;
    db.prepare('UPDATE bonuses SET wagered = ?, status = ? WHERE id = ?').run(wagered, wagered >= b.wager_required ? 'completed' : 'active', b.id);
  }
}

// Forfeit removes every active bonus amount (or whatever is left of the balance) so the rest can be withdrawn.
function forfeit(db, userId) {
  const list = allActive(db, userId);
  if (!list.length) throw new AppError('No active bonus');
  let removed = 0;
  for (const b of list) {
    const take = Math.min(b.amount, ledger.balance(db, userId));
    if (take > 0) ledger.post(db, userId, 'bonus_forfeit', -take, `bonus:${b.id}`);
    removed += take;
    db.prepare("UPDATE bonuses SET status = 'forfeited' WHERE id = ?").run(b.id);
  }
  return { removed, forfeited: list.length };
}

// The next deposit bonus the player can get, or null when all have been used.
function nextOffer(db, userId) {
  return offers()[creditedDeposits(db, userId)] || null;
}

// Where the user stands with deposit bonuses: eligible | opted_out | claimed (all offers used up).
// 'expired' is kept for old callers: it now means the same as claimed.
function welcomeState(db, userId) {
  if (!nextOffer(db, userId)) return 'claimed';
  return db.prepare('SELECT wants_welcome_bonus FROM users WHERE id = ?').get(userId).wants_welcome_bonus ? 'eligible' : 'opted_out';
}

// Opt in or out of deposit bonuses. Possible while any of them is still to come.
function setWelcomeOptIn(db, userId, optIn) {
  if (!nextOffer(db, userId)) throw new AppError('All deposit bonuses have already been used');
  db.prepare('UPDATE users SET wants_welcome_bonus = ? WHERE id = ?').run(optIn ? 1 : 0, userId);
  return { welcome: welcomeState(db, userId) };
}

// Combined view of every active bonus, for the progress bar.
function activeSummary(db, userId) {
  const list = allActive(db, userId);
  if (!list.length) return null;
  const sum = (k) => list.reduce((s, b) => s + b[k], 0);
  return {
    id: list[0].id, amount: sum('amount'), wagerRequired: sum('wager_required'), wagered: sum('wagered'),
    bonuses: list.map((b) => ({ id: b.id, kind: b.kind, name: NAMES[b.kind] || b.kind, amount: b.amount, wagerRequired: b.wager_required, wagered: b.wagered })),
  };
}

function status(db, userId) {
  const c = config.welcomeBonus;
  const next = nextOffer(db, userId);
  return {
    offer: { matchPercent: c.matchPercent, maxBonus: c.maxBonus, minDeposit: c.minDeposit, wagerMultiplier: c.wagerMultiplier, maxBetWhileActive: c.maxBetWhileActive },
    offers: offers(),
    next,
    welcome: welcomeState(db, userId),
    active: activeSummary(db, userId),
    history: db.prepare('SELECT id, kind, amount, wager_required, wagered, status, created_at FROM bonuses WHERE user_id = ? ORDER BY id DESC').all(userId)
      .map((h) => ({ ...h, name: NAMES[h.kind] || h.kind })),
  };
}

module.exports = { onDeposit, checkBet, onWager, forfeit, status, active, allActive, activeSummary, setWelcomeOptIn, welcomeState, nextOffer, offers };
