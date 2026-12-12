// Player levels and rakeback.
//
// Levels: every stake counts towards a lifetime total. Reaching level L takes config.vip.levelBase x L²
// wagered, so each level costs a little more than the one before and there is no top level.
//
// Rakeback: every stake accrues stake x house edge x share, where the share depends on how much the player has
// wagered this week (config.rakeback.weekly). It builds up in user_vip.rakeback_milli and is moved to the
// balance when the player claims it from the balance menu.
const config = require('./config');
const ledger = require('./ledger');
const { AppError } = require('./errors');

const DAY = 86_400_000;

// Monday 00:00 UTC of the week that contains t.
function weekStart(t = Date.now()) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - day * DAY;
}
const weekKey = (t) => new Date(weekStart(t)).toISOString().slice(0, 10);

// Total wagered (cents) needed to reach a level.
const levelAt = (level) => config.vip.levelBase * level * level;

function levelFor(wagered) {
  let l = Math.floor(Math.sqrt(Math.max(0, wagered) / config.vip.levelBase));
  while (levelAt(l + 1) <= wagered) l++; // guard against float rounding either way
  while (l > 0 && levelAt(l) > wagered) l--;
  return l;
}

function tierFor(level) {
  let t = config.vip.tiers[0];
  for (const tier of config.vip.tiers) if (level >= tier[0]) t = tier;
  return { name: t[1], color: t[2], from: t[0] };
}

// Share of the house edge (%) paid back for a given amount wagered this week, and the next step up.
function rateFor(weekWagered) {
  const steps = config.rakeback.weekly;
  let i = 0;
  while (i + 1 < steps.length && weekWagered >= steps[i + 1][0]) i++;
  return { share: steps[i][1], next: steps[i + 1] ? { at: steps[i + 1][0], share: steps[i + 1][1] } : null };
}

const vipRow = (db, userId) => db.prepare('SELECT wagered, rakeback_milli, rakeback_claimed FROM user_vip WHERE user_id = ?').get(userId)
  || { wagered: 0, rakeback_milli: 0, rakeback_claimed: 0 };
const weekWagered = (db, userId, t) => db.prepare('SELECT wagered FROM vip_weekly WHERE user_id = ? AND week = ?').get(userId, weekKey(t))?.wagered || 0;

// Call inside every bet transaction, with the stake that was just taken.
function onWager(db, userId, amount, game, t = Date.now()) {
  if (!(amount > 0)) return;
  const week = weekKey(t);
  const { share } = rateFor(weekWagered(db, userId, t));
  const edge = config.rakeback.edge[game] ?? 0;
  const milli = Math.floor((amount * 1000 * edge * share) / 100);
  db.prepare(`INSERT INTO user_vip (user_id, wagered, rakeback_milli) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET wagered = wagered + excluded.wagered, rakeback_milli = rakeback_milli + excluded.rakeback_milli`)
    .run(userId, amount, milli);
  db.prepare(`INSERT INTO vip_weekly (user_id, week, wagered) VALUES (?, ?, ?)
    ON CONFLICT(user_id, week) DO UPDATE SET wagered = wagered + excluded.wagered`).run(userId, week, amount);
}

// Level only: cheap enough for /api/me and chat.
function level(db, userId) {
  const l = levelFor(vipRow(db, userId).wagered);
  return { level: l, ...tierFor(l) };
}

function status(db, userId, t = Date.now()) {
  const v = vipRow(db, userId);
  const l = levelFor(v.wagered);
  const tier = tierFor(l);
  const nextTier = config.vip.tiers.find((x) => x[0] > l);
  const week = weekWagered(db, userId, t);
  const rate = rateFor(week);
  const avgEdge = config.rakeback.edge.roulette;
  return {
    level: l,
    tier,
    nextTier: nextTier ? { name: nextTier[1], color: nextTier[2], level: nextTier[0] } : null,
    wagered: v.wagered,
    levelFrom: levelAt(l), // wagered total where this level started
    levelTo: levelAt(l + 1), // and where the next one starts
    rakeback: {
      available: Math.floor(v.rakeback_milli / 1000),
      claimed: v.rakeback_claimed,
      minClaim: config.rakeback.minClaim,
      share: rate.share, // % of the house edge
      perHundred: (100 * avgEdge * rate.share) / 100, // Coins back per 100 Coins wagered on a 6% game
      next: rate.next,
      weekWagered: week,
      weekEndsAt: weekStart(t) + 7 * DAY,
    },
  };
}

function claim(db, userId) {
  const v = vipRow(db, userId);
  const cents = Math.floor(v.rakeback_milli / 1000);
  if (cents < config.rakeback.minClaim) throw new AppError('No rakeback to claim yet. It builds up as you play.');
  db.prepare('UPDATE user_vip SET rakeback_milli = rakeback_milli - ?, rakeback_claimed = rakeback_claimed + ? WHERE user_id = ?')
    .run(cents * 1000, cents, userId);
  const balance = ledger.post(db, userId, 'rakeback', cents, 'rakeback');
  return { claimed: cents, balance };
}

// What the front end needs to draw badges and the levels table.
function publicConfig() {
  return { levelBase: config.vip.levelBase, tiers: config.vip.tiers, rakeback: config.rakeback.weekly, edge: config.rakeback.edge };
}

module.exports = { onWager, level, status, claim, levelFor, levelAt, tierFor, rateFor, weekStart, publicConfig };
