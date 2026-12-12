// Player levels and rakeback.
//
// Levels: every stake counts towards a lifetime total. Reaching level L takes config.vip.levelBase x L²
// wagered, so each level costs a little more than the one before and there is no top level.
//
// Rakeback: every stake accrues stake x house edge x share, where the share depends on how much the player has
// wagered this week (config.rakeback.weekly). It builds up in user_vip.rakeback_milli and is moved to the
// balance when the player claims it from the balance menu.
//
// VIP perks (config.vip.perks, one row per tier): a rakeback boost on top of the weekly share, and level-up rewards.
// Every bet also builds up levelup_milli (stake x edge x the tier's levelUp %) and tierup_milli (x config.vip.tierUp %).
// Reaching a new level moves levelup_milli into reward_milli; reaching a new tier also moves tierup_milli. Rewards
// are claimed from the balance menu like rakeback. All of it is a share of the house edge, so it can't be farmed.
//
// onWager also credits referral commission (src/referrals.js), so every game that records its stakes here pays
// affiliates too without any change of its own.
const config = require('./config');
const ledger = require('./ledger');
const referrals = require('./referrals');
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

function tierIndex(level) {
  let i = 0;
  config.vip.tiers.forEach((t, j) => { if (level >= t[0]) i = j; });
  return i;
}
const perksAt = (i) => config.vip.perks[i] || config.vip.perks[config.vip.perks.length - 1];

function tierFor(level) {
  const i = tierIndex(level);
  const t = config.vip.tiers[i];
  return { name: t[1], color: t[2], from: t[0] };
}

// Share of the house edge (%) paid back for a given amount wagered this week, and the next step up.
function rateFor(weekWagered) {
  const steps = config.rakeback.weekly;
  let i = 0;
  while (i + 1 < steps.length && weekWagered >= steps[i + 1][0]) i++;
  return { share: steps[i][1], next: steps[i + 1] ? { at: steps[i + 1][0], share: steps[i + 1][1] } : null };
}

const VIP_COLS = 'wagered, rakeback_milli, rakeback_claimed, levelup_milli, tierup_milli, reward_milli, rewards_claimed';
const vipRow = (db, userId) => db.prepare(`SELECT ${VIP_COLS} FROM user_vip WHERE user_id = ?`).get(userId)
  || { wagered: 0, rakeback_milli: 0, rakeback_claimed: 0, levelup_milli: 0, tierup_milli: 0, reward_milli: 0, rewards_claimed: 0 };
const weekWagered = (db, userId, t) => db.prepare('SELECT wagered FROM vip_weekly WHERE user_id = ? AND week = ?').get(userId, weekKey(t))?.wagered || 0;

// Call inside every bet transaction, with the stake that was just taken.
function onWager(db, userId, amount, game, t = Date.now()) {
  if (!(amount > 0)) return;
  const week = weekKey(t);
  const before = vipRow(db, userId);
  const levelBefore = levelFor(before.wagered);
  const tierBefore = tierIndex(levelBefore);
  const perks = perksAt(tierBefore);
  const { share } = rateFor(weekWagered(db, userId, t));
  const edgeMilli = amount * 1000 * (config.rakeback.edge[game] ?? 0); // the house's expected profit, thousandths of a cent
  const part = (pct) => Math.floor((edgeMilli * pct) / 100);
  db.prepare(`INSERT INTO user_vip (user_id, wagered, rakeback_milli, levelup_milli, tierup_milli) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET wagered = wagered + excluded.wagered, rakeback_milli = rakeback_milli + excluded.rakeback_milli,
      levelup_milli = levelup_milli + excluded.levelup_milli, tierup_milli = tierup_milli + excluded.tierup_milli`)
    .run(userId, amount, part(share + perks.rakebackBoost), part(perks.levelUp), part(config.vip.tierUp));
  db.prepare(`INSERT INTO vip_weekly (user_id, week, wagered) VALUES (?, ?, ?)
    ON CONFLICT(user_id, week) DO UPDATE SET wagered = wagered + excluded.wagered`).run(userId, week, amount);

  const levelAfter = levelFor(before.wagered + amount);
  if (levelAfter > levelBefore) {
    const v = vipRow(db, userId);
    const tierAfter = tierIndex(levelAfter);
    const newTier = tierAfter > tierBefore;
    const tierName = config.vip.tiers[tierAfter][1];
    const log = db.prepare('INSERT INTO vip_rewards (user_id, kind, level, tier, amount_milli) VALUES (?, ?, ?, ?, ?)');
    log.run(userId, 'level', levelAfter, tierName, v.levelup_milli);
    if (newTier) log.run(userId, 'tier', levelAfter, tierName, v.tierup_milli);
    db.prepare(`UPDATE user_vip SET reward_milli = reward_milli + ?, levelup_milli = 0${newTier ? ', tierup_milli = 0' : ''} WHERE user_id = ?`)
      .run(v.levelup_milli + (newTier ? v.tierup_milli : 0), userId);
  }
  referrals.onWager(db, userId, amount, game);
}

// Level only: cheap enough for /api/me and chat.
function level(db, userId) {
  const l = levelFor(vipRow(db, userId).wagered);
  return { level: l, ...tierFor(l) };
}

function status(db, userId, t = Date.now()) {
  const v = vipRow(db, userId);
  const l = levelFor(v.wagered);
  const ti = tierIndex(l);
  const tier = tierFor(l);
  const perks = perksAt(ti);
  const nextTier = config.vip.tiers[ti + 1];
  const week = weekWagered(db, userId, t);
  const rate = rateFor(week);
  const avgEdge = config.rakeback.edge.roulette;
  const share = rate.share + perks.rakebackBoost;
  return {
    level: l,
    tier,
    perks: { ...perks, tierUp: config.vip.tierUp },
    nextTier: nextTier ? { name: nextTier[1], color: nextTier[2], level: nextTier[0], perks: perksAt(ti + 1) } : null,
    wagered: v.wagered,
    levelFrom: levelAt(l), // wagered total where this level started
    levelTo: levelAt(l + 1), // and where the next one starts
    rakeback: {
      available: Math.floor(v.rakeback_milli / 1000),
      claimed: v.rakeback_claimed,
      minClaim: config.rakeback.minClaim,
      share, // % of the house edge, tier boost included
      baseShare: rate.share,
      boost: perks.rakebackBoost,
      perHundred: (100 * avgEdge * share) / 100, // Coins back per 100 Coins wagered on a 6% game
      next: rate.next ? { at: rate.next.at, share: rate.next.share + perks.rakebackBoost } : null,
      weekWagered: week,
      weekEndsAt: weekStart(t) + 7 * DAY,
    },
    rewards: {
      available: Math.floor(v.reward_milli / 1000),
      claimed: v.rewards_claimed,
      minClaim: config.vip.minClaim,
      // Building up for the next level / tier (paid when it's reached).
      pendingLevel: Math.floor(v.levelup_milli / 1000),
      pendingTier: Math.floor(v.tierup_milli / 1000),
      recent: db.prepare('SELECT kind, level, tier, amount_milli, created_at FROM vip_rewards WHERE user_id = ? ORDER BY id DESC LIMIT 10').all(userId)
        .map((r) => ({ kind: r.kind, level: r.level, tier: r.tier, amount: Math.floor(r.amount_milli / 1000), at: r.created_at })),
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

function claimRewards(db, userId) {
  const v = vipRow(db, userId);
  const cents = Math.floor(v.reward_milli / 1000);
  if (cents < config.vip.minClaim) throw new AppError('No VIP rewards to claim yet. You get one at every new level.');
  db.prepare('UPDATE user_vip SET reward_milli = reward_milli - ?, rewards_claimed = rewards_claimed + ? WHERE user_id = ?')
    .run(cents * 1000, cents, userId);
  const balance = ledger.post(db, userId, 'vip_reward', cents, 'vip');
  return { claimed: cents, balance };
}

// What the front end needs to draw badges and the levels table.
function publicConfig() {
  return { levelBase: config.vip.levelBase, tiers: config.vip.tiers, perks: config.vip.perks, tierUp: config.vip.tierUp, rakeback: config.rakeback.weekly, edge: config.rakeback.edge };
}

module.exports = { onWager, level, status, claim, claimRewards, tierIndex, levelFor, levelAt, tierFor, rateFor, weekStart, publicConfig };
