// Central configuration. All money is stored as integer cents of a Coin (1 Coin = 100 cents ≈ 1 USD).
module.exports = {
  // MODE:
  //   play    - mock payment provider, "simulate deposit" button, no real funds (default)
  //   sandbox - real NOWPayments integration pointed at its sandbox environment
  //   live    - production. Refuses to start without a licence number and all provider keys.
  MODE: process.env.MODE || 'play',
  LICENSE_NUMBER: process.env.LICENSE_NUMBER || '',
  PUBLIC_URL: process.env.PUBLIC_URL || 'http://localhost:3000', // used for webhook + redirect URLs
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
  MIN_AGE: 18,
  MIN_BET: 10, // 0.10 Coins
  MAX_BET: 10_000_00, // 10,000 Coins

  roulette: {
    // 15 slots like the classic case-site wheel: 0 = green, 1-7 = red, 8-14 = black.
    slots: 15,
    // Total return multipliers (stake included). 2x/14x gives ~93.3% RTP (6.7% edge) on every bet;
    // the jackpot contribution below gives some of that back (net edge ~6.2%).
    // Spec said "12:1 for green": set green to 12 for that, which lowers green RTP to 80%.
    payout: { red: 2, black: 2, green: 14 },
    // Shared wheel: everyone bets in the same window, then it spins.
    bettingSeconds: 20,
    spinSeconds: 8, // 6s spin animation + 2s showing the result
    jackpot: {
      streak: 3, // green this many rounds in a row pays the jackpot to that round's green bets
      seed: 100_00, // pool restarts here after a payout (100 Coins)
      contributionPercent: 0.5, // share of every roulette bet added to the pool (paid by the house)
      dripPerRound: 5, // 0.05 Coins added every round so the pool keeps counting up; 0 to turn off
    },
  },
  // Shared rounds like roulette: everyone bets in the same window, the rocket flies, then the crash
  // stays on screen for a few seconds before the next betting window opens.
  crash: { houseEdge: 0.06, maxMultiplier: 1000, growthPerMs: 0.00007, bettingSeconds: 20, crashedSeconds: 5 },
  // Standard payouts: wins pay 1:1 (winPays 2), blackjack 3:2. House edge ~0.6% with perfect basic strategy.
  // Lowering winPays raises it (1.88 = 6.0%), but the strategy chart in public/blackjack.js must then be recomputed.
  // npm run house-edge shows the edge for the current rules.
  blackjack: { blackjackPays: 2.5, winPays: 2, dealerHitsSoft17: false },
  // Every number is the total returned per 1 Coin staked (2 = even money, 12 = 11:1).
  // Cards come from an infinite deck. House edge per bet (npm run house-edge recomputes these):
  // Player 6.1%, Banker 6.1%, Tie 14.1%, pairs 7.7%, Either Pair 11.2%, Perfect Pair 7.7%,
  // Player Bonus 6.4%, Banker Bonus 9.3%.
  baccarat: {
    payout: { player: 1.89, banker: 1.84, tie: 9 },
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

  // In-house slots. Every pay is a multiple of the total bet unless noted. Symbol weights are per cell.
  // Tuned to ~94% RTP by simulation: npm run slots-rtp (prints every mode; test/slots.test.js checks them).
  slots: {
    // Bet sizes offered by the selector (Coins). Any amount between MIN_BET and MAX_BET is accepted by the API.
    betSizes: [0.1, 0.2, 0.4, 0.5, 1, 2, 4, 5, 10, 20, 50, 100],
    jamboree: {
      maxWin: 2500, // win cap per paid spin, free spins included (x bet)
      // Line pays for 3 / 4 / 5 in a row, as multiples of the line bet (total bet / 20).
      pays: {
        king: [40, 150, 750], squid: [25, 100, 400], blob: [15, 60, 250],
        heart: [10, 30, 100], star: [8, 25, 80], cube: [6, 20, 60], drop: [5, 15, 50],
      },
      scatterPays: { 3: 2, 4: 10, 5: 50 },
      freeSpins: { 3: 10, 4: 12, 5: 15 },
      retrigger: 5, // 3+ scatters in free spins
      maxFreeSpins: 60,
      reels: {
        base: [0, 1, 2, 3, 4].map((r) => ({ drop: 30, cube: 28, star: 26, heart: 24, blob: 14, squid: 10, king: 7, wild: r >= 1 && r <= 3 ? 9 : 0, scatter: 3.5 })),
        free: [0, 1, 2, 3, 4].map((r) => ({ drop: 30, cube: 28, star: 26, heart: 24, blob: 14, squid: 10, king: 7, wild: r >= 1 && r <= 3 ? 10.4 : 0, scatter: 2 })),
      },
    },
    cascade: {
      maxWin: 5000,
      tiers: [8, 10, 12, 15], // minimum count for each pay column below
      pays: {
        nova: [12, 30, 60, 150], ufo: [5, 12, 30, 75], rocket: [3, 6, 15, 45], planet: [2, 4, 12, 30],
        ruby: [1.2, 2.2, 7.5, 18], amethyst: [1, 1.8, 6, 15], topaz: [0.6, 1.2, 4, 9], emerald: [0.5, 1, 3, 7.5], sapphire: [0.3, 0.75, 2.2, 6],
      },
      symbols: {
        base: { sapphire: 160, emerald: 150, topaz: 140, amethyst: 120, ruby: 110, planet: 90, rocket: 80, ufo: 70, nova: 55, scatter: 17.9, orb: 7 },
        ante: { sapphire: 160, emerald: 150, topaz: 140, amethyst: 120, ruby: 110, planet: 90, rocket: 80, ufo: 70, nova: 55, scatter: 21.8, orb: 7 },
        free: { sapphire: 160, emerald: 150, topaz: 140, amethyst: 120, ruby: 110, planet: 90, rocket: 80, ufo: 70, nova: 55, scatter: 10, orb: 53 },
      },
      // Orb multiplier values and their weights.
      orbs: { 2: 400, 3: 300, 4: 240, 5: 200, 6: 160, 8: 120, 10: 100, 12: 70, 15: 60, 20: 40, 25: 30, 50: 12, 100: 6, 250: 2, 500: 1 },
      scatterPays: { 4: 3, 5: 5, 6: 100 },
      trigger: 4, // scatters for free spins
      freeSpins: 15,
      retrigger: { scatters: 3, spins: 5 },
      maxFreeSpins: 100,
      anteCost: 1.25, // "Bonus chance" bet: 1.25x stake, more scatters
      buyPrice: 100, // bonus buy: x bet, starts the free spins directly
    },
    carnival: {
      maxWin: 66666,
      maxHeights: [4, 6, 6, 6, 6, 3],
      // Chance of each reel height per spin (free spins always use full height).
      heights: [
        { 2: 3, 3: 4, 4: 3 }, { 2: 2, 3: 3, 4: 3, 5: 2, 6: 1 }, { 2: 2, 3: 3, 4: 3, 5: 2, 6: 1 },
        { 2: 2, 3: 3, 4: 3, 5: 2, 6: 1 }, { 2: 2, 3: 3, 4: 3, 5: 2, 6: 1 }, { 2: 1, 3: 1 },
      ],
      // Pay per way for 3 / 4 / 5 / 6 reels in a row (x bet). A way's pay is multiplied by its wild multipliers.
      pays: {
        ringmaster: [0.275, 0.6875, 1.375, 4.125], strongman: [0.22, 0.55, 1.1, 2.75], fortune: [0.165, 0.4125, 0.825, 2.2], mask: [0.1375, 0.33, 0.6875, 1.65],
        candy: [0.055, 0.11, 0.22, 0.55], balloon: [0.055, 0.11, 0.22, 0.55], popcorn: [0.0412, 0.0825, 0.165, 0.4125], ticket: [0.0412, 0.0825, 0.165, 0.4125],
      },
      symbols: {
        base: [0, 1, 2, 3, 4, 5].map((r) => ({ ticket: 30, popcorn: 30, balloon: 27, candy: 27, mask: 18, fortune: 15, strongman: 12, ringmaster: 10, curse: r >= 1 && r <= 4 ? 4 : 0, scatter: 2.94 })),
        free: [0, 1, 2, 3, 4, 5].map((r) => ({ ticket: 30, popcorn: 30, balloon: 27, candy: 27, mask: 18, fortune: 15, strongman: 12, ringmaster: 10, curse: r >= 1 && r <= 4 ? 0.9 : 0, scatter: 1.5 })),
      },
      // Multiplier a cursed card reveals, with weights.
      curse: { base: { 2: 50, 3: 25, 4: 12, 5: 8, 10: 5 }, free: { 2: 50, 3: 25, 4: 12, 5: 8, 10: 5 } },
      freeSpins: { 3: 8, 4: 10, 5: 12, 6: 15 },
      retrigger: { scatters: 3, spins: 3 },
      maxFreeSpins: 60,
      // Bonus buys (price x bet). Higher tiers start the free spins with cursed wilds already stuck on the reels.
      buyTiers: {
        normal: { price: 100, spins: 10, startWilds: 0 },
        better: { price: 250, spins: 10, startWilds: 1, startCurse: { 2: 60, 3: 25, 4: 10, 5: 5 } },
        super: { price: 2000, spins: 10, startWilds: 3, startCurse: { 2: 32, 3: 31, 4: 19, 5: 18 } },
      },
    },
  },

  welcomeBonus: {
    matchPercent: 100, // 100% match of first deposit
    maxBonus: 100_00, // up to 100 Coins
    minDeposit: 10_00, // 10 Coins
    wagerMultiplier: 30, // bonus amount x30 must be wagered
    maxBetWhileActive: 10_00, // 10 Coins
    // Share of each bet that counts towards wagering. Blackjack keeps standard payouts (~0.6% edge), so it only
    // counts 10%, or players could clear the bonus almost for free. Every other game has ~6% and counts 100%.
    wagerContribution: { roulette: 1, crash: 1, blackjack: 0.1, baccarat: 1, jamboree: 1, cascade: 1, carnival: 1 },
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
  deposits: { minCoins: 10_00, maxCoins: 50_000_00, addressMinCoins: Number(process.env.DEPOSIT_ADDRESS_MIN || 1_00), rateCacheSeconds: 60 },
  withdrawals: {
    minCoins: 20_00,
    requireKyc: true,
    // manual   - every withdrawal waits in the admin panel; you send the crypto yourself and mark it paid (default)
    // provider - approved withdrawals are paid out through NOWPayments, small ones automatically (limits below)
    payouts: process.env.WITHDRAWAL_PAYOUTS === 'provider' ? 'provider' : 'manual',
    // Withdrawals at or under this go out automatically; larger ones wait for an admin (AML review).
    autoApproveMaxCoins: Number(process.env.WITHDRAWAL_AUTO_APPROVE_MAX || 500_00),
    // Caps on automatic payouts, so a stolen account or a bug can't drain the hot wallet. Over a cap, the
    // withdrawal waits for an admin instead.
    autoApproveDailyPerUser: Number(process.env.WITHDRAWAL_AUTO_DAILY_PER_USER || 1_000_00),
    autoApproveHourlyTotal: Number(process.env.WITHDRAWAL_AUTO_HOURLY_TOTAL || 5_000_00),
    maxCoins: Number(process.env.WITHDRAWAL_MAX || 100_000_00),
  },
};
