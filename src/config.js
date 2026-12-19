// Central configuration. All money is stored as integer cents of a Coin (1 Coin = 100 cents).
// Exchange rate: 1 USD = COINS_PER_USD Coins. Every Coin amount below is sized for this rate.
// Changing it on a live site also needs existing balances rescaled: src/db.js does that once at startup
// (see rescaleForCoinRate) by comparing it with the rate the database was last run with.
module.exports = {
  // MODE:
  //   play    - mock payment provider, "simulate deposit" button, no real funds (default)
  //   sandbox - real NOWPayments integration pointed at its sandbox environment
  //   live    - production. Refuses to start without a licence number and all provider keys.
  MODE: process.env.MODE || 'play',
  LICENSE_NUMBER: process.env.LICENSE_NUMBER || '',
  PUBLIC_URL: process.env.PUBLIC_URL || 'http://localhost:3000', // used for webhook + redirect URLs
  // Who handles crypto deposits outside play mode:
  //   selfhosted  - our own watch-only HD wallets + blockchain watcher, no payment company (default)
  //   nowpayments - NOWPayments gateway (needs a merchant account)
  PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER === 'nowpayments' ? 'nowpayments' : 'selfhosted',
  // Self-hosted deposits. Paste ACCOUNT-level extended PUBLIC keys from your own wallet (never a seed or private key).
  // A chain without a key is simply not offered. Sandbox mode uses the test networks.
  selfhosted: {
    testnet: process.env.MODE !== 'live' && process.env.SELFHOSTED_MAINNET !== '1',
    chains: {
      // Bitcoin native segwit (bc1...): zpub/xpub of m/84'/0'/0' (testnet: vpub/tpub of m/84'/1'/0')
      btc: { xpub: process.env.BTC_XPUB || '', api: process.env.BTC_API || '', confirmations: Number(process.env.BTC_CONFIRMATIONS || 2) },
      // Litecoin native segwit (ltc1...): zpub/Ltub of m/84'/2'/0'
      ltc: { xpub: process.env.LTC_XPUB || '', api: process.env.LTC_API || '', confirmations: Number(process.env.LTC_CONFIRMATIONS || 6) },
      // Dogecoin legacy (D...): dgub/xpub of m/44'/3'/0'. Mainnet only (BlockCypher has no Dogecoin testnet).
      doge: { xpub: process.env.DOGE_XPUB || '', api: process.env.DOGE_API || '', token: process.env.BLOCKCYPHER_TOKEN || '', confirmations: Number(process.env.DOGE_CONFIRMATIONS || 6) },
      // Ethereum + USDT/USDC (ERC-20) on the same addresses: xpub of m/44'/60'/0' (MetaMask/Ledger "account" path).
      // Needs an RPC URL: your own node, or a provider such as Alchemy/Infura/QuickNode.
      eth: { xpub: process.env.ETH_XPUB || '', rpc: process.env.ETH_RPC_URL || '', confirmations: Number(process.env.ETH_CONFIRMATIONS || 12) },
    },
    pollSeconds: Number(process.env.CHAIN_POLL_SECONDS || 20),
    // Addresses nobody has opened recently are checked this often (catches players reusing an old address).
    idleCheckMinutes: Number(process.env.CHAIN_IDLE_CHECK_MINUTES || 10),
  },
  nowpayments: {
    apiKey: process.env.NOWPAYMENTS_API_KEY || '',
    ipnSecret: process.env.NOWPAYMENTS_IPN_SECRET || '',
    // Payout API needs the dashboard login for a short-lived JWT, and the 2FA secret if payout 2FA is on.
    email: process.env.NOWPAYMENTS_EMAIL || '',
    password: process.env.NOWPAYMENTS_PASSWORD || '',
    totpSecret: process.env.NOWPAYMENTS_2FA_SECRET || '',
    baseUrl: process.env.NOWPAYMENTS_BASE_URL || (process.env.MODE === 'live' ? 'https://api.nowpayments.io' : 'https://api-sandbox.nowpayments.io'),
  },
  kyc: {
    // Documents are encrypted at rest (AES-256-GCM). Set a 64-hex-char key in production and back it up:
    // losing it makes stored documents unreadable.
    encryptionKey: process.env.KYC_ENCRYPTION_KEY || '',
    storageDir: process.env.KYC_STORAGE_DIR || 'kyc-storage',
    maxFileBytes: 10 * 1024 * 1024,
    allowedTypes: ['image/jpeg', 'image/png', 'application/pdf'],
    // Document types a user must upload before submitting for review.
    required: ['id_document', 'proof_of_address', 'selfie'],
  },
  PORT: Number(process.env.PORT || 3000),
  // Set HOST=127.0.0.1 once nginx/Caddy is in front, so the app can't be reached around the proxy.
  HOST: process.env.HOST || '0.0.0.0',
  // Number of reverse proxies in front of the app (1 with nginx/Caddy). Leave 0 when clients connect directly,
  // otherwise anyone can fake their IP with an X-Forwarded-For header and dodge rate limits.
  TRUST_PROXY: Number(process.env.TRUST_PROXY || 0),
  DB_PATH: process.env.DB_PATH || 'casino.db',
  // Betting bots (src/bots.js): fake players that play every game through the real API, so every feature runs
  // with players going at it. Play mode only: never started in sandbox or live, whatever these say.
  // BOTS=0 turns them off. Each bot is topped back up to `fund` when it drops under `topUpBelow`.
  bots: {
    count: Math.max(0, Math.min(500, Number(process.env.BOTS ?? 0) || 0)),
    minBet: Number(process.env.BOTS_MIN_BET || 10), // Coins
    maxBet: Number(process.env.BOTS_MAX_BET || 50),
    fund: 10_000_00, // 10,000 Coins each
    topUpBelow: 500_00,
    // Pause between one bot's bets, ms "min-max". 150 bots at 3-8 s is about 27 bets a second in all.
    pace: String(process.env.BOTS_PACE_MS || '3000-8000').split('-').map(Number),
  },
  MIN_AGE: 18,
  // Countries (ISO 3166 alpha-2) that can't sign up, deposit or play. Your licence lists the ones you must refuse
  // (Curaçao licences, for example, usually exclude the US, UK, France, the Netherlands, Spain, Australia and the
  // Curaçao / Aruba / Bonaire islands, plus sanctioned countries). BLOCKED_COUNTRIES replaces the default list.
  // GEO_COUNTRY_HEADER names a request header your proxy / CDN fills with the visitor's country (Cloudflare:
  // cf-ipcountry). When set, visitors from a blocked country can't sign up, log in, deposit or bet either.
  blockedCountries: (process.env.BLOCKED_COUNTRIES ?? 'US,GB,FR,NL,ES,AU,CW,AW,BQ,SX,IR,KP,CU,SY,RU,BY').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean),
  geoCountryHeader: (process.env.GEO_COUNTRY_HEADER || '').toLowerCase(),
  // Operator details shown on the Terms and Privacy pages and in the footer. Fill these in before going live.
  operator: {
    name: process.env.OPERATOR_NAME || '',
    address: process.env.OPERATOR_ADDRESS || '',
    licence: process.env.LICENSE_NUMBER || '',
    licensor: process.env.LICENSOR || '', // e.g. "Curaçao Gaming Authority"
    supportEmail: process.env.SUPPORT_EMAIL || '',
  },
  // Outgoing email (password resets): src/mailer.js.
  mail: { smtpUrl: process.env.SMTP_URL || '', from: process.env.MAIL_FROM || 'FeatureSpins <no-reply@localhost>' },
  COINS_PER_USD: 12,
  MIN_BET: 1_00, // 1 Coin (≈ 0.08 USD)
  // No maximum bet: any stake up to your balance. MAX_AMOUNT is only an overflow guard (keeps
  // stake x the biggest multiplier well inside safe integer range).
  MAX_AMOUNT: 99_999_999_99, // 99,999,999.99 Coins (crash: amount x 100000 stays under 2^53)

  roulette: {
    // 15 slots like the classic case-site wheel: 0 = green, 1-7 = red, 8-14 = black.
    slots: 15,
    // Total return multipliers (stake included). 2x/14x gives ~93.3% RTP (6.7% edge) on every bet;
    // the jackpot contribution below gives some of that back (net edge ~6.2%).
    // Spec said "12:1 for green": set green to 12 for that, which lowers green RTP to 80%.
    payout: { red: 2, black: 2, green: 14 },
    // Shared wheel: everyone bets in the same window, then it spins.
    bettingSeconds: 10, // new-round countdown (10 s for every round game)
    closingSeconds: 2.5, // "Bets closing…": bets are refused, then the wheel spins
    spinSeconds: 8, // 6s spin animation + 2s showing the result
    jackpot: {
      streak: 3, // green this many rounds in a row pays the jackpot to that round's green bets
      seed: 1_200_00, // pool restarts here after a payout (1,200 Coins ≈ 100 USD)
      contributionPercent: 0.5, // share of every roulette bet added to the pool (paid by the house)
      // 0.20 Coins added every round so the pool keeps counting up; 0 to turn off. Was 0.60 before launch, which on a
      // quiet site added ~2,500 Coins (≈ 210 USD) a day of house money to a pool nobody was betting into.
      dripPerRound: 20,
      // The pool stops growing here (contributions and drip both stop) until it is won. 6,000 Coins ≈ 500 USD.
      // 0 = no cap.
      maxPool: 6_000_00,
    },
    // Bonus round: about 1 round in 150 is a bonus round where colors pay 4x and green 36x (same wheel, same result
    // formula). Whether a round is a bonus round comes from its seed (second float < chance) and stays secret until
    // betting closes, so nobody can bet only into bonus rounds. A bonus round returns 186.7% on red/black and 240%
    // on green; at 1 in 150 that adds 0.62% (red/black) and 0.98% (green) to the long-run return:
    //   red/black edge 6.67% -> 6.04%, green edge 6.67% -> 5.69% (before the 0.5% jackpot contribution).
    // Admins can force the next round to be a bonus round (marked "admin-triggered"); the result still comes from the seed.
    bonus: {
      chance: 1 / 150,
      payout: { red: 4, black: 4, green: 36 },
    },
  },
  // Mega Roulette: one shared wheel, bet on a multiplier. A win pays the multiplier on top of the stake
  // (1x pays 1:1, 50x pays 50:1). Segment counts (54 in all, each segment equally likely):
  //   1x  25 segments  46.3% chance  returns 2x   RTP 92.6%
  //   3x  13 segments  24.1% chance  returns 4x   RTP 96.3%
  //   5x   8 segments  14.8% chance  returns 6x   RTP 88.9%
  //   50x  1 segment    1.9% chance  returns 51x  RTP 94.4%  (about once every 54 rounds)
  //   miss 7 segments  13.0% chance  pays nobody
  // 1x can't take much more than half the wheel: at 27+ segments it would pay back 100% or more.
  // Change a count and the wheel is rebuilt to match.
  mega: {
    counts: { 50: 1, 0: 7, 5: 8, 3: 13, 1: 25 },
    bettingSeconds: 10,
    closingSeconds: 2.5,
    spinSeconds: 14, // ~11 s spin + 3 s showing the result
  },
  // Shared rounds: after each crash the crashed screen stays up for bettingSeconds while everyone bets
  // on the next round, then the rocket launches.
  crash: { houseEdge: 0.06, maxMultiplier: 1000, growthPerMs: 0.00007, bettingSeconds: 10 },
  // Standard payouts: wins pay 1:1 (winPays 2), blackjack 3:2. House edge ~0.6% with perfect basic strategy.
  // Lowering winPays raises it (1.88 = 6.0%), but the strategy chart in public/blackjack.js must then be recomputed.
  // npm run house-edge shows the edge for the current rules.
  blackjack: { blackjackPays: 2.5, winPays: 2, dealerHitsSoft17: false },
  // Surge Blackjack: standard blackjack plus a Surge fee on every round (fee x the main stake, never on doubles or
  // splits). Before the deal, `counts` picks how many of the six final totals (17, 18, 19, 20, 21, Blackjack) surge
  // and `values` picks each one's multiplier. Win a hand on a surged total and that multiplier charges your NEXT
  // round, which must rebet the same stake: every winning hand there pays multiplier to 1 (a blackjack
  // pays the better of 3:2 and the multiplier). A golden card (golden.chance per round, one of your first two cards)
  // makes its hand pay golden.pays to 1 if that hand wins. No insurance or side bets.
  // House edge with optimal play, the carried multiplier included: 3.97% of everything wagered (stake + fee), which is
  // 5.96% of the main stake. A charge is worth (x the stake, next round) 2x 0.43, 3x 0.89, 5x 1.84, 8x 3.27, 12x 5.19,
  // 25x 11.48. The golden card alone hands back ~2.6% of the stake. Recompute with npm run house-edge -- --surge.
  surge: {
    fee: 0.5,
    counts: { 1: 10, 2: 38, 3: 38, 4: 14 },
    values: { 2: 25, 3: 25, 5: 22, 8: 14, 12: 9, 25: 5 },
    golden: { chance: 1 / 250, pays: 15 },
    dealerHitsSoft17: false,
  },
  // Every number is the total returned per 1 Coin staked (2 = even money, 12 = 11:1).
  // Cards come from an infinite deck. House edge per bet (npm run house-edge recomputes these):
  // Player 1.2% (even money) and Banker 1.1% (0.95:1), like a real table, Tie 14.1%, pairs 7.7%, Either Pair 11.2%, Perfect Pair 7.7%,
  // Player Bonus 6.4%, Banker Bonus 9.3%.
  baccarat: {
    payout: { player: 2, banker: 1.95, tie: 9 },
    sideBets: {
      playerPair: 12, // 11:1, first two Player cards share a rank
      bankerPair: 12, // 11:1, first two Banker cards share a rank
      eitherPair: 6, // 5:1, a pair in either hand
      perfectPair: { one: 23, both: 151 }, // 22:1 suited pair in one hand, 150:1 in both
      // Player / Banker Bonus: win with a natural 1:1, natural tie pushes,
      // non-natural win pays by winning margin (9 points = 30:1 ... 4 points = 1:1; 1 = push).
      // Player wins by bigger margins less often than Banker, so its table pushes a 4-point win.
      bonus: {
        natural: 2, naturalTie: 1,
        margin: {
          player: { 9: 31, 8: 11, 7: 7, 6: 5, 5: 3, 4: 1 },
          banker: { 9: 31, 8: 11, 7: 7, 6: 5, 5: 3, 4: 2 },
        },
      },
    },
  },
  // Dice: roll 0.00-99.99. Multiplier = (1 - houseEdge) * 100 / winChance, so every bet returns 94%.
  // maxChance 93% keeps the lowest multiplier above 1x (0.94 / 0.93 = 1.0107x): every winning roll pays more than the stake.
  dice: { houseEdge: 0.06, minChance: 0.01, maxChance: 93 },
  // Mines: a 5x5 grid hides 1-24 mines. Each safe tile raises the multiplier; cash out any time, or hit a mine and lose.
  // Multiplier after k safe tiles = (1 - houseEdge) / P(k safe tiles in a row), rounded down to 0.01x, so every
  // cash-out point returns 94%. With 1 mine the first tile pays 0.97x (below the stake); from the second it pays more.
  mines: { houseEdge: 0.06, tiles: 25, maxMultiplier: 1_000_000 },
  // Limbo: pick a target multiplier; the result is (1 - houseEdge) / (1 - roll), so P(result >= target) = 94% / target.
  limbo: { houseEdge: 0.06, minTarget: 1.01, maxTarget: 1_000_000 },
  // Towers: climb 9 rows, picking one tile per row. Each difficulty sets tiles per row and how many hide a skull.
  // Multiplier after k rows = (1 - houseEdge) / (safe / tiles)^k, rounded down to 0.01x (94% at every step).
  towers: {
    houseEdge: 0.06, rows: 9, maxMultiplier: 1_000_000,
    difficulties: {
      easy: { tiles: 4, bombs: 1 }, medium: { tiles: 3, bombs: 1 }, hard: { tiles: 2, bombs: 1 },
      expert: { tiles: 3, bombs: 2 }, master: { tiles: 4, bombs: 3 },
    },
  },
  plinko: {
    // Payout tables (stake included), listed edge -> center for one half of the board; the other half mirrors.
    // Each table is tuned to ~94% RTP (same 6% edge as crash and dice). test/unit.test.js checks every one.
    rows: [8, 12, 16],
    maxBalls: 100, // most balls one click can drop
    tables: {
      8: { easy: [5.6, 2, 1.1, 0.9, 0.5], normal: [13, 3, 1.2, 0.7, 0.3], hard: [28, 3.7, 1.4, 0.3, 0.2] },
      12: { easy: [9, 3, 1.5, 1.2, 1, 1, 0.5], normal: [33, 10, 4, 1.8, 1, 0.6, 0.3], hard: [140, 22, 8, 1.8, 0.7, 0.2, 0.2] },
      16: { easy: [15, 8, 2, 1.4, 1.3, 1.2, 1, 1, 0.4], normal: [100, 40, 10, 5, 2.8, 1.4, 0.9, 0.5, 0.3], hard: [1000, 130, 26, 9, 3.6, 1.8, 0.2, 0.2, 0.2] },
    },
    // Extreme mode: always 16 rows. 10,000x needs all 16 bounces the same way: 1 in 65,536 per edge.
    extreme: { rows: 16, table: [10000, 400, 40, 6, 1.6, 0.4, 0.2, 0, 0] },
  },

  // Player vs player games. The house takes houseCut of every pot (stake included) and never plays a side,
  // except the coinflip house bot, which takes the open side at the same odds (winner gets 2 x stake x 0.95).
  // Stakes count towards wagering, levels and rakeback when the game is decided (not when the stake is
  // put down), so cancelled coinflips and jackpot entries taken back never count.
  pvp: {
    houseCut: 0.05,
    // Two accounts of one person could pass bonus money to each other through a PvP pot, so PvP is closed
    // while a deposit bonus is active. Set true to allow it anyway.
    allowWithBonus: false,
  },
  coinflip: {
    maxOpenPerPlayer: 5, // open (unjoined) games one player can have at once
    // The creator can call the house bot to take the other side. Seconds the game must have been open first
    // (0 = straight away).
    botAfterSeconds: 0,
    flipSeconds: 8, // longest coin animation (each flip is random, about 3-8 s); the result is decided at the join, this is only for the browser
  },
  jackpot: {
    minPlayers: 5, // the pot waits for this many different players...
    roundSeconds: 60, // ...then counts down this long while more can join
    // If minPlayers haven't joined this long after the first entry, the pot draws by itself (needs 2+ players;
    // a lone player keeps waiting, and a second player arriving after that starts lateSeconds instead).
    fallbackSeconds: 5 * 60,
    lateSeconds: 10,
    spinSeconds: 7, // the wheel spin after the draw
    showSeconds: 4, // winner shown before the next round opens
    maxEntriesPerPlayer: 10, // deposits one player can make into one round
    maxPlayers: 50,
    announceMinCoins: 1_200_00, // wins at or over this (1,200 Coins ≈ 100 USD) are announced in chat
  },

  // Live chat shown beside every game. Off by default: the panel shows "Coming soon" and chat rain is off
  // ("Forecast shows sunny days"). CHAT=1 turns both back on.
  chat: {
    enabled: process.env.CHAT === '1',
    maxLength: 200, // characters per message
    history: 60, // messages sent to a browser when it opens the chat
    keep: 5000, // rows kept in the database; older ones are pruned
    cooldownMs: 1500, // minimum gap between two messages from one player
    perMinute: 12, // and at most this many a minute
    duplicateWindowMs: 60_000, // the same text twice within this window is refused
    allowLinks: false, // links are the usual phishing / spam vector in casino chats
    maxMuteMinutes: 7 * 24 * 60,
  },

  // Tipping: players gift Coins to each other from the chat (/tip or the Tip button on a name).
  // Every tip is two ledger rows in one transaction, so Coins only ever move, they are never created.
  // Rules against abuse (bonus laundering, stolen accounts, spam):
  tips: {
    enabled: true,
    minCoins: 12_00, // smallest tip (≈ 1 USD)
    maxCoins: 12_000_00, // largest single tip (≈ 1,000 USD)
    dailyMaxCoins: 60_000_00, // ≈ 5,000 USD, most a player can send in any 24 hours
    cooldownMs: 10_000, // gap between two tips from one player
    perHour: 20, // and at most this many an hour
    requireKyc: true, // sender must be verified, same as for withdrawals (received tips can be withdrawn)
    minLevel: 3, // sender must have reached this level (level 3 = 1,080 Coins wagered), so fresh accounts can't tip
    announceMinCoins: 12_00, // tips at or over this are announced in chat
  },

  // ---------------------------------------------------------------- Promotions (src/rewards.js and friends)
  // Every free reward goes through rewards.grant() and is paid one of two ways:
  //   cash  - normal Coins, but counted as a deposit for the 3x deposit wagering rule (like a received tip), so a
  //           free reward can't be withdrawn without being played through or paying the early-withdrawal fee
  //   bonus - a bonus with its own wagering (wagerMultiplier x the amount, 45x by default). Locks withdrawals until
  //           wagered or forfeited, and the bonus max bet applies, exactly like the deposit bonuses.
  // Admins can change most of the numbers below on the Admin page (saved in the database, they win over this file).
  rewards: {
    // Alt-account guard: a reward that anyone can claim (rain, daily case, reloads, promo codes) can only be claimed by
    // one account per IP address. Accounts that have logged in from the same IP count as the same player.
    // Off in play mode, where every test account comes from the same computer.
    ipGuard: process.env.REWARDS_IP_GUARD ? process.env.REWARDS_IP_GUARD === '1' : process.env.MODE === 'live' || process.env.MODE === 'sandbox',
  },
  // Chat rain: a pot split evenly between the players who join it while it is open.
  rain: {
    enabled: true,
    everyMinutes: 60, // the house starts a rain this often
    potCoins: 24_00, // house pot per rain (≈ 2 USD), so ≈ 48 USD a day in total
    joinSeconds: 60, // how long each rain stays open for joining
    maxEntries: 100,
    // Who can join: level, recent real wagering and recent chatting keep throwaway accounts out.
    minLevel: 2, // level 2 = 480 Coins wagered in total
    minWager24h: 60_00, // must have wagered 60 Coins (≈ 5 USD) in the last 24 hours
    chattedWithinMinutes: 60, // must have said something in chat in the last hour (0 = not needed)
    requireKyc: false,
    mode: 'cash',
    // Players can start a rain or add to an open one from their own balance. Same rules as tipping.
    player: { enabled: true, minCoins: 60_00, maxCoins: 12_000_00, dailyMaxCoins: 60_000_00, minLevel: 3, requireKyc: true },
  },
  // Wager races: everyone's wagering in the period is ranked and the top places win prizes when it ends.
  // Blackjack counts 10% (its edge is ~0.6%), every other game 100%, like the bonus wagering.
  races: {
    enabled: true,
    daily: { prizes: [50_00, 30_00, 20_00, 10_00, 5_00, 5_00], minWager: 60_00 }, // 120 Coins ≈ 10 USD, ends 00:00 UTC
    weekly: { prizes: [250_00, 150_00, 100_00, 60_00, 40_00, 20_00, 20_00, 20_00, 20_00, 20_00], minWager: 600_00 }, // 700 Coins ≈ 58 USD, ends Monday 00:00 UTC
    weight: { blackjack: 0.1, surge: 0.5 },
    mode: 'cash',
  },
  // Reload bonuses: claim once a day / once a week. The amount depends on your level ([from level, Coins cents]),
  // but is never more than capEdgeShare of the house edge on what you wagered in the period before (so a reload
  // is always a share of what the house expects to have won from you, and an idle account gets nothing).
  reload: {
    enabled: true,
    daily: [[5, 1_00], [10, 2_00], [25, 5_00], [50, 10_00], [100, 20_00], [150, 40_00], [400, 100_00], [1000, 200_00]],
    weekly: [[5, 6_00], [10, 12_00], [25, 30_00], [50, 60_00], [100, 120_00], [150, 240_00], [400, 600_00], [1000, 1_200_00]],
    capEdgeShare: 0.05, // was 0.1 before launch
    mode: 'cash',
  },
  // Daily free case: one free open per day (UTC) for players who have deposited and reached minLevel.
  // [prize in cents, weight]. Expected value with these numbers: ~0.27 Coins a day.
  dailyCase: {
    enabled: true,
    minLevel: 1,
    requireDeposit: true,
    prizes: [[5, 500], [10, 300], [25, 120], [50, 50], [1_00, 20], [5_00, 8], [50_00, 2]],
    mode: 'cash',
  },
  // Promo codes are made on the Admin page. These are the defaults for a new code.
  promos: { defaultMode: 'bonus', defaultWagerMultiplier: 45 },
  // Achievement rewards in cents (0 = badge only). The achievements themselves are listed in src/achievements.js.
  achievements: {
    enabled: true,
    rewards: {
      first_bet: 20, wager_1k: 1_00, wager_10k: 5_00, wager_100k: 30_00, wager_1m: 120_00,
      multi_10x: 20, multi_100x: 1_00, multi_1000x: 5_00, all_games: 1_00, first_deposit: 1_00,
      race_podium: 5_00, rain_catcher: 0, chatter: 0, big_win: 0,
    },
    mode: 'cash',
  },

  // Player levels. Everyone starts at level 0 and levels up from the total amount they have wagered.
  // Reaching level L takes levelBase x L² wagered in total, so each level costs 240 Coins (≈ 20 USD) more than the last:
  // level 1 = 120 Coins, 10 = 12,000, 100 = 1.2M, 500 = 30M, 1000 = 120M, 2000 = 480M. There is no top level.
  // Tiers come with perks (below): a rakeback boost and level-up rewards.
  vip: {
    levelBase: 120_00, // 120 Coins ≈ 10 USD
    // [first level, name, colour]. The colour tints the level badge.
    tiers: [
      [0, 'Unranked', '#93a0b4'], [1, 'Bronze', '#d08b4f'], [10, 'Silver', '#c3ccd9'], [50, 'Gold', '#f2b632'],
      [150, 'Platinum', '#4fd6c4'], [400, 'Diamond', '#6aa9ff'], [1000, 'Obsidian', '#a77bff'], [2000, 'Legend', '#ff5d8f'],
    ],
    // VIP perks, one row per tier above (same order). Every reward is a share of the house edge on the player's own
    // bets (stake x the game's edge from rakeback.edge x the share), never a fixed amount, so no tier can be farmed
    // at a profit, blackjack included.
    //   rakebackBoost - percentage points added to the weekly rakeback share (Gold on the 5% step gets 7%)
    //   levelUp       - % of the edge on bets made since the last level-up, paid out at each new level
    // Launch values (Dec 2026): about half of the pre-launch numbers (boost 0-5, level-up 0.5-2%, tier-up 1%).
    perks: [
      { rakebackBoost: 0, levelUp: 0.25 }, // Unranked
      { rakebackBoost: 0, levelUp: 0.25 }, // Bronze
      { rakebackBoost: 0.5, levelUp: 0.4 }, // Silver
      { rakebackBoost: 1, levelUp: 0.5 }, // Gold
      { rakebackBoost: 1.5, levelUp: 0.6 }, // Platinum
      { rakebackBoost: 2, levelUp: 0.75 }, // Diamond
      { rakebackBoost: 2.5, levelUp: 1 }, // Obsidian
      { rakebackBoost: 3, levelUp: 1 }, // Legend
    ],
    // Reaching a new tier also pays this % of the edge on every bet made in the tier before it, on top of the level-up reward.
    tierUp: 0.5,
    minClaim: 1, // cents
  },
  // Worst case for the house (a Legend on the top weekly rakeback step who was referred by an affiliate):
  // rakeback 10 + 3, level-up 1, tier-up 0.5, affiliate commission 10 = 24.5% of the edge (was 38% before launch).
  // Typical players get 3-8% back, and the house keeps three quarters of its edge or more on every bet.
  // test/referrals.test.js checks this.

  // Referrals / affiliates. Every player gets a link (/?ref=CODE). Players who sign up with it are theirs for life, and
  // the referrer earns commission = the referred player's stake x the game's house edge x commission %, claimable
  // any time from the Affiliates page. Since it is a share of the edge, the house always keeps most of what a referred
  // player is expected to lose, and referring yourself can never pay (you'd lose the full edge to get 10% of it back).
  referrals: {
    commission: 10, // % of the house edge
    minClaim: 1, // cents
    // A code can be added after signup until the account is this old, as long as it has made no deposit yet.
    lateLinkDays: 7,
    // Self-referral guards: refuse the link when the new account shares a signup/login IP or a postal address
    // with the referrer. Turn blockSameIp off if many real players share one IP (cafés, campuses, carrier NAT).
    blockSameIp: true,
    blockSameAddress: true,
  },
  // Rakeback: a share of the house edge on every bet is paid back, claimable any time from the balance menu.
  // The share grows with how much the player has wagered this week (weeks start Monday 00:00 UTC).
  // Rakeback = stake x the game's house edge x the share, so it is always a slice of the expected profit:
  // at 6% edge, 3% -> 0.18% of the stake, 10% -> 0.60%. The house keeps 90-97% of its edge.
  rakeback: {
    // [weekly wager in cents needed, share of the house edge in %]. 0 / 500 / 2.5k / 10k / 50k / 250k USD.
    // Launch values (Dec 2026); before launch it was 5 / 7.5 / 10 / 12.5 / 15 / 20.
    weekly: [[0, 3], [6_000_00, 4], [30_000_00, 5], [120_000_00, 6.5], [600_000_00, 8], [3_000_000_00, 10]],
    // House edge used per game. Kept at or below the real edge, so rakeback can never beat the house:
    // blackjack is ~0.6% with perfect strategy, so it earns almost nothing (same reason it counts 10% for the bonus);
    // baccarat's Player (~1.2%) and Banker (~1.1%) bets pay like a real table, so baccarat uses the lower edge.
    edge: { roulette: 0.06, mega: 0.035, surge: 0.035, crash: 0.06, dice: 0.06, plinko: 0.06, baccarat: 0.01, mines: 0.06, limbo: 0.06, towers: 0.06, blackjack: 0.005, coinflip: 0.05, jackpot: 0.05 },
    minClaim: 1, // cents (0.01 Coins)
  },

  welcomeBonus: {
    matchPercent: 100, // 100% match of first deposit
    // Match per deposit: 1st deposit 100%, 2nd 50%, 3rd 75%. Each has the same cap, minimum and wagering.
    depositMatches: [100, 50, 75],
    maxBonus: 1_200_00, // up to 1,200 Coins (≈ 100 USD)
    minDeposit: 120_00, // 120 Coins (≈ 10 USD)
    wagerMultiplier: 45, // bonus amount x45 must be wagered
    maxBetWhileActive: 120_00, // 120 Coins (≈ 10 USD)
    // Share of each bet that counts towards wagering. Blackjack keeps standard payouts (~0.6% edge), so it only
    // counts 10%, or players could clear the bonus almost for free. Baccarat's Player and Banker bets pay like a real table (~1.1-1.2% edge),
    // so baccarat counts 20%. Surge Blackjack (~4% of stake + fee) counts 50%. Every other game has ~6% and counts 100%.
    wagerContribution: { roulette: 1, mega: 1, crash: 1, blackjack: 0.1, surge: 0.5, baccarat: 0.2, coinflip: 1, jackpot: 1, slots: 1, live: 0.1 },
  },

  // Every deposit has to be bet 3x before it can be withdrawn. Withdrawing earlier is allowed, but 15% of the
  // part that is still not wagered through is kept as a fee (shown to the player before they confirm).
  // All games count the full stake here: this is a money-laundering / card-testing guard, not a bonus.
  depositWagering: {
    multiplier: 3,
    earlyWithdrawalFeePercent: 15,
  },

  responsibleGambling: {
    // Raising or removing a deposit limit only takes effect after this delay (lowering is immediate).
    limitIncreaseDelayHours: 24,
    // "Take a break" and self-exclusion lengths a player can choose. Neither can be undone early.
    breaks: { '24h': 24, '7d': 7 * 24, '30d': 30 * 24 },
    selfExclusions: { '6m': 183 * 24, '1y': 365 * 24, '5y': 5 * 365 * 24 },
  },
  avatar: { maxBytes: 256 * 1024 },

  // minCoins/maxCoins apply to fixed-amount deposit requests. Payments to a permanent address are credited at
  // whatever arrives; ones under addressMinCoins are kept for an admin instead of credited (dust).
  // Defaults: 120 / 600,000 / 12 Coins (≈ 10 / 50,000 / 1 USD).
  // Third-party casino games (Slots and Live games pages). Pragmatic Play and other studios only sell through a
  // licensed contract, usually via a game aggregator (Hub88, SoftSwiss, SlotsLaunch-style APIs ...). Until all four
  // settings below are filled the pages show the catalog with a "connect a provider" notice and games can't start.
  // The aggregator calls our seamless wallet at PUBLIC_URL/api/webhooks/casino (see src/casino.js for the protocol).
  casino: {
    aggregator: process.env.CASINO_AGGREGATOR || '', // a display name, e.g. "Hub88"
    apiUrl: (process.env.CASINO_API_URL || '').replace(/\/+$/, ''),
    operatorId: process.env.CASINO_OPERATOR_ID || '',
    secret: process.env.CASINO_API_SECRET || '', // shared HMAC secret for launch requests and wallet callbacks
    currency: process.env.CASINO_CURRENCY || 'USD', // wallet currency the aggregator talks in (Coins are converted)
    // Origins the game iframe and official thumbnails load from (space separated), added to the page's CSP.
    frameOrigins: (process.env.CASINO_FRAME_ORIGINS || '').split(/\s+/).filter(Boolean),
    imageOrigins: (process.env.CASINO_IMAGE_ORIGINS || '').split(/\s+/).filter(Boolean),
    sessionHours: 12,
  },
  // dropAfterHours: a payment seen on chain that hasn't confirmed or been seen again in this long is marked dropped
  // (fee-replaced, double-spent or reorged out). It goes back to confirming if it shows up again.
  deposits: { minCoins: 120_00, maxCoins: 600_000_00, addressMinCoins: Number(process.env.DEPOSIT_ADDRESS_MIN || 12_00), rateCacheSeconds: 60, dropAfterHours: Number(process.env.DEPOSIT_DROP_AFTER_HOURS || 72) },
  withdrawals: {
    minCoins: 240_00, // ≈ 20 USD
    requireKyc: true,
    // manual   - every withdrawal waits in the admin panel; you send the crypto yourself and mark it paid (default)
    // provider - approved withdrawals are paid out through NOWPayments, small ones automatically (limits below)
    payouts: process.env.WITHDRAWAL_PAYOUTS === 'provider' ? 'provider' : 'manual',
    // Withdrawals at or under this go out automatically; larger ones wait for an admin (AML review).
    autoApproveMaxCoins: Number(process.env.WITHDRAWAL_AUTO_APPROVE_MAX || 6_000_00),
    // Defaults ≈ 500 USD per withdrawal, 1,000 USD per player per day, 5,000 USD per hour, 100,000 USD max.
    // Caps on automatic payouts, so a stolen account or a bug can't drain the hot wallet. Over a cap, the
    // withdrawal waits for an admin instead.
    autoApproveDailyPerUser: Number(process.env.WITHDRAWAL_AUTO_DAILY_PER_USER || 12_000_00),
    autoApproveHourlyTotal: Number(process.env.WITHDRAWAL_AUTO_HOURLY_TOTAL || 60_000_00),
    maxCoins: Number(process.env.WITHDRAWAL_MAX || 1_200_000_00),
  },
};
