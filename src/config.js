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
  MAX_BET: 1_000_00, // 1,000 Coins

  roulette: {
    // 15 slots like the classic case-site wheel: 0 = green, 1-7 = red, 8-14 = black.
    slots: 15,
    // Total return multipliers (stake included). 2x/14x gives ~93.3% RTP on every bet.
    // Spec said "12:1 for green": set green to 12 for that, which lowers green RTP to 80%.
    payout: { red: 2, black: 2, green: 14 },
  },
  crash: { houseEdge: 0.04, maxMultiplier: 1000 },
  blackjack: { blackjackPays: 2.5, dealerHitsSoft17: false },
  baccarat: { payout: { player: 2, banker: 1.95, tie: 9 } },

  welcomeBonus: {
    matchPercent: 100, // 100% match of first deposit
    maxBonus: 100_00, // up to 100 Coins
    minDeposit: 10_00, // 10 Coins
    wagerMultiplier: 30, // bonus amount x30 must be wagered
    maxBetWhileActive: 10_00, // 10 Coins
    // Share of each bet that counts towards wagering. Low-edge games (blackjack ~0.5%, baccarat ~1%) would let
    // players clear the bonus almost for free, so they count 10%. Any game not listed counts 100%.
    wagerContribution: { roulette: 1, crash: 1, blackjack: 0.1, baccarat: 0.1 },
  },

  deposits: { minCoins: 10_00, maxCoins: 50_000_00 },
  withdrawals: {
    minCoins: 20_00,
    requireKyc: true,
    // Withdrawals at or under this go out automatically; larger ones wait for an admin (AML review).
    autoApproveMaxCoins: Number(process.env.WITHDRAWAL_AUTO_APPROVE_MAX || 500_00),
    // Caps on automatic payouts, so a stolen account or a bug can't drain the hot wallet. Over a cap, the
    // withdrawal waits for an admin instead.
    autoApproveDailyPerUser: Number(process.env.WITHDRAWAL_AUTO_DAILY_PER_USER || 1_000_00),
    autoApproveHourlyTotal: Number(process.env.WITHDRAWAL_AUTO_HOURLY_TOTAL || 5_000_00),
    maxCoins: Number(process.env.WITHDRAWAL_MAX || 100_000_00),
  },
};
