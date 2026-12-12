// Reload bonuses, the daily free case and achievements: the things on the Rewards page that a player claims.
//
// Reloads (config.reload): once per UTC day and once per week (Monday start). The amount comes from the player's
// level, capped at capEdgeShare x the house edge on what they wagered in the previous 24 hours / 7 days. So a reload
// is always a slice of what the house expects to have won from that player, and an idle alt account gets 0.
//
// Daily case (config.dailyCase): one free open per UTC day for players who deposited and reached minLevel. The prize
// is drawn with the player's own provably fair seed (fair.nextRoll), like a bet, and the roll is stored with the claim.
//
// Achievements: checked when the player opens the page or claims (no hooks in the games), from the bets, levels,
// deposits, chat and race tables. Each pays its config.achievements.rewards amount once.
//
// All payouts go through rewards.grant() (cash = counts as a deposit for the 3x rule, see src/rewards.js) and are
// recorded in reward_claims with a UNIQUE (player, kind, period), so a double click pays once.
const config = require('./config');
const fair = require('./fair');
const vip = require('./vip');
const rewards = require('./rewards');
const { tx } = require('./db');
const { AppError } = require('./errors');

const DAY = rewards.DAY;
const GAMES = ['roulette', 'crash', 'blackjack', 'baccarat', 'dice', 'plinko'];

// [id, name, description, test(stats) -> [progress, goal]]
const ACHIEVEMENTS = [
  ['first_bet', 'First bet', 'Place your first bet', (s) => [s.bets, 1]],
  ['first_deposit', 'Funded', 'Make your first deposit', (s) => [s.deposits, 1]],
  ['wager_1k', 'Warming up', 'Wager 1,000 Coins in total', (s) => [s.wagered, 1_000_00]],
  ['wager_10k', 'High roller', 'Wager 10,000 Coins in total', (s) => [s.wagered, 10_000_00]],
  ['wager_100k', 'Whale', 'Wager 100,000 Coins in total', (s) => [s.wagered, 100_000_00]],
  ['wager_1m', 'Legend', 'Wager 1,000,000 Coins in total', (s) => [s.wagered, 1_000_000_00]],
  ['multi_10x', 'Double digits', 'Win 10x or more on one bet', (s) => [s.bestMulti >= 10 ? 1 : 0, 1]],
  ['multi_100x', 'Hundredfold', 'Win 100x or more on one bet', (s) => [s.bestMulti >= 100 ? 1 : 0, 1]],
  ['multi_1000x', 'One in a thousand', 'Win 1,000x or more on one bet', (s) => [s.bestMulti >= 1000 ? 1 : 0, 1]],
  ['all_games', 'Explorer', 'Play every original game', (s) => [s.games, GAMES.length]],
  ['big_win', 'Jackpot feeling', 'Win 1,200 Coins or more on one bet', (s) => [s.bigWin >= 1_200_00 ? 1 : 0, 1]],
  ['race_podium', 'Podium', 'Finish top 3 in a wager race', (s) => [s.podiums, 1]],
  ['rain_catcher', 'Singing in the rain', 'Catch 10 chat rains', (s) => [s.rains, 10]],
  ['chatter', 'Chatterbox', 'Send 100 chat messages', (s) => [s.chats, 100]],
];

function createPerks(db, { now = () => Date.now() } = {}) {
  // ---------------------------------------------------------------- Reloads
  function reloadAmount(period, level) {
    let amount = 0;
    for (const [from, cents] of config.reload[period] || []) if (level >= from) amount = cents;
    return amount;
  }
  function reloadInfo(userId, period, t = now()) {
    const key = period === 'daily' ? rewards.dayKey(t) : new Date(vip.weekStart(t)).toISOString().slice(0, 10);
    const nextAt = period === 'daily' ? rewards.dayStart(t) + DAY : vip.weekStart(t) + 7 * DAY;
    const level = vip.level(db, userId).level;
    const base = reloadAmount(period, level);
    const firstLevel = (config.reload[period] || [])[0]?.[0] ?? null;
    const wagered = rewards.weightedWager(db, userId, t - (period === 'daily' ? DAY : 7 * DAY), t + 1000);
    const edge = config.rakeback.edge.roulette; // 6%: blackjack is already weighted down in weightedWager
    const cap = Math.floor(wagered * edge * config.reload.capEdgeShare);
    const amount = Math.min(base, cap);
    const claim = rewards.claimed(db, userId, `reload_${period}`, key);
    return { period, key, level, base, cap, amount, wagered, nextAt, claimed: !!claim, claimedAmount: claim?.amount || 0, unlockLevel: firstLevel };
  }
  function claimReload(userId, period, ip) {
    if (!config.reload.enabled) throw new AppError('Reloads are turned off', 403);
    if (period !== 'daily' && period !== 'weekly') throw new AppError('Unknown reload', 404);
    const info = reloadInfo(userId, period);
    if (info.claimed) throw new AppError(`You've already claimed this ${period === 'daily' ? "day's" : "week's"} reload`, 409);
    if (!info.base) throw new AppError(`Reach level ${info.unlockLevel} to unlock reloads`, 403);
    if (info.amount <= 0) throw new AppError(`Wager in the last ${period === 'daily' ? '24 hours' : '7 days'} to unlock your reload`, 403);
    rewards.assertEligible(db, userId, { what: 'claim a reload', now: now() });
    return tx(db, () => {
      rewards.assertNoAltClaim(db, userId, `reload_${period}`, info.key, ip);
      if (!rewards.recordClaim(db, userId, { kind: `reload_${period}`, period: info.key, ip, amount: info.amount, detail: { level: info.level, wagered: info.wagered }, now: now() })) {
        throw new AppError("You've already claimed this reload", 409);
      }
      const balance = rewards.grant(db, userId, { source: `reload_${period}`, amount: info.amount, ref: info.key, mode: config.reload.mode });
      return { period, amount: info.amount, balance };
    });
  }

  // ---------------------------------------------------------------- Daily case
  function caseInfo(userId, t = now()) {
    const c = config.dailyCase;
    const key = rewards.dayKey(t);
    const claim = rewards.claimed(db, userId, 'daily_case', key);
    return {
      enabled: c.enabled, minLevel: c.minLevel, requireDeposit: c.requireDeposit, key, nextAt: rewards.dayStart(t) + DAY,
      prizes: c.prizes.map(([amount, weight]) => ({ amount, chance: weight / c.prizes.reduce((a, p) => a + p[1], 0) })),
      opened: claim ? { amount: claim.amount, ...JSON.parse(claim.detail || '{}') } : null,
    };
  }
  function openCase(userId, ip) {
    const c = config.dailyCase;
    if (!c.enabled) throw new AppError('The daily case is turned off', 403);
    const key = rewards.dayKey(now());
    if (rewards.claimed(db, userId, 'daily_case', key)) throw new AppError("You've opened today's case. Come back tomorrow!", 409);
    rewards.assertEligible(db, userId, { minLevel: c.minLevel, requireDeposit: c.requireDeposit, what: 'open the daily case', now: now() });
    return tx(db, () => {
      rewards.assertNoAltClaim(db, userId, 'daily_case', key, ip);
      const roll = fair.nextRoll(db, userId);
      const [f] = roll.floats(1);
      const total = c.prizes.reduce((a, p) => a + p[1], 0);
      let x = f * total, index = 0;
      while (index < c.prizes.length - 1 && x >= c.prizes[index][1]) { x -= c.prizes[index][1]; index++; }
      const amount = c.prizes[index][0];
      const seedHash = db.prepare('SELECT server_seed_hash FROM seeds WHERE id = ?').get(roll.seedId).server_seed_hash;
      if (!rewards.recordClaim(db, userId, { kind: 'daily_case', period: key, ip, amount, detail: { index, seedId: roll.seedId, seedHash, nonce: roll.nonce, roll: f }, now: now() })) {
        throw new AppError("You've opened today's case", 409);
      }
      const balance = rewards.grant(db, userId, { source: 'daily_case', amount, ref: key, mode: c.mode });
      return { amount, index, nonce: roll.nonce, seedHash, balance };
    });
  }

  // ---------------------------------------------------------------- Achievements
  function playerStats(userId) {
    const b = db.prepare(`SELECT COUNT(*) AS bets, COUNT(DISTINCT game) AS games,
        COALESCE(MAX(CASE WHEN amount >= ? THEN CAST(payout AS REAL) / amount END), 0) AS best,
        COALESCE(MAX(payout - amount), 0) AS bigWin
      FROM bets WHERE user_id = ? AND status = 'settled' AND amount > 0`).get(config.MIN_BET, userId);
    const games = db.prepare(`SELECT COUNT(DISTINCT game) AS n FROM bets WHERE user_id = ? AND status = 'settled' AND game IN (${GAMES.map(() => '?').join(',')})`).get(userId, ...GAMES).n;
    const has = (sql, ...a) => db.prepare(sql).get(...a)?.n || 0;
    return {
      bets: b.bets, games, bestMulti: b.best, bigWin: b.bigWin,
      wagered: db.prepare('SELECT wagered FROM user_vip WHERE user_id = ?').get(userId)?.wagered || 0,
      deposits: has("SELECT COUNT(*) AS n FROM deposits WHERE user_id = ? AND status = 'credited'", userId),
      chats: has("SELECT COUNT(*) AS n FROM chat_messages WHERE user_id = ? AND kind = 'user'", userId),
      rains: has('SELECT COUNT(*) AS n FROM rain_entries WHERE user_id = ? AND amount > 0', userId),
      podiums: db.prepare("SELECT detail FROM reward_claims WHERE user_id = ? AND kind = 'race'").all(userId)
        .filter((r) => (JSON.parse(r.detail || '{}').place || 99) <= 3).length,
    };
  }
  function achievements(userId) {
    const s = playerStats(userId);
    const got = new Map(db.prepare("SELECT period, amount, created_at FROM reward_claims WHERE user_id = ? AND kind = 'achievement'").all(userId).map((r) => [r.period, r]));
    return ACHIEVEMENTS.map(([id, name, description, test]) => {
      const [progress, goal] = test(s);
      const claim = got.get(id);
      return { id, name, description, progress: Math.min(progress, goal), goal, done: progress >= goal, claimed: !!claim, reward: config.achievements.rewards[id] || 0, claimedAt: claim?.created_at || null };
    });
  }
  function claimAchievement(userId, id) {
    if (!config.achievements.enabled) throw new AppError('Achievements are turned off', 403);
    const a = achievements(userId).find((x) => x.id === id);
    if (!a) throw new AppError('Unknown achievement', 404);
    if (a.claimed) throw new AppError('Already claimed', 409);
    if (!a.done) throw new AppError('Not unlocked yet', 403);
    rewards.assertEligible(db, userId, { what: 'claim rewards', now: now() });
    return tx(db, () => {
      if (!rewards.recordClaim(db, userId, { kind: 'achievement', period: id, amount: a.reward, now: now() })) throw new AppError('Already claimed', 409);
      const balance = a.reward > 0 ? rewards.grant(db, userId, { source: 'achievement', amount: a.reward, ref: id, mode: config.achievements.mode }) : null;
      return { id, amount: a.reward, balance };
    });
  }

  function status(userId) {
    return {
      reload: config.reload.enabled ? { daily: reloadInfo(userId, 'daily'), weekly: reloadInfo(userId, 'weekly'), tiers: { daily: config.reload.daily, weekly: config.reload.weekly }, capEdgeShare: config.reload.capEdgeShare } : null,
      dailyCase: caseInfo(userId),
      achievements: config.achievements.enabled ? achievements(userId) : [],
      modes: { reload: config.reload.mode, dailyCase: config.dailyCase.mode, achievements: config.achievements.mode, rain: config.rain.mode, races: config.races.mode },
      depositWagering: config.depositWagering.multiplier,
      history: db.prepare('SELECT kind, period, amount, created_at FROM reward_claims WHERE user_id = ? AND amount > 0 ORDER BY id DESC LIMIT 30').all(userId),
    };
  }

  return { status, claimReload, openCase, claimAchievement, achievements, reloadInfo };
}

module.exports = { createPerks, ACHIEVEMENTS };
