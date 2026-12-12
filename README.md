# Coins Casino

A crypto casino where every balance is shown in **Coins** (1 Coin ≈ 1 USD). Games: Roulette (red / black / green), three in-house slots (Jelly Jamboree, Cosmic Cascade, Midnight Carnival), Crash, Plinko, Dice, Blackjack vs dealer, Baccarat. All results are provably fair.

## Run it

Needs Node 22.5+ (uses the built-in `node:sqlite`).

```bash
npm install
npm start            # http://localhost:3000, play mode
npm test
npm run make-admin -- you@example.com   # after signing up; then log in again and turn on 2FA (profile page) to open the Admin page
# Admin page: withdrawal requests and held deposits, search players and give/take Coins (logged in the ledger with your reason), review KYC
```

## Modes

| MODE | Payments | Use |
|---|---|---|
| `play` (default) | Mock provider. The deposit page gets a "Simulate payment" box. | Local development and demos |
| `sandbox` | Real NOWPayments API, sandbox environment | Testing the real integration end to end |
| `live` | Real NOWPayments, production | Only after you hold a licence. Refuses to start without `LICENSE_NUMBER`, `KYC_ENCRYPTION_KEY`, an `https://` `PUBLIC_URL` and `NODE_ENV=production` |

Copy `.env.example` to `.env` and fill it in (load it with `node --env-file=.env src/server.js`).

## What's in it

- **Accounts**: signup asks for first/last name, email, password, date of birth (18+ enforced server-side), address, city, postal code, country, optional phone. Passwords hashed with scrypt; httpOnly SameSite session cookies. Optional 2FA for players, required for admins.
- **Crypto deposits** (`src/wallet.js`, `src/providers/payments.js`): BTC, ETH, USDT (TRC-20 and ERC-20), USDC, LTC, SOL, TRX and DOGE through NOWPayments. Each player gets a **permanent deposit address per coin** (with QR code) the first time they open it. Anything sent there is credited automatically when NOWPayments reports it final, at the rate at that moment (NOWPayments' own fiat value when it sends one, otherwise its live rate). The deposit list shows each payment as soon as it's seen on chain, with confirmations and an explorer link. Deposit limits and breaks/self-exclusion still apply: no address is shown during a break, and money that arrives anyway (or goes over a limit, or is under `DEPOSIT_ADDRESS_MIN`) is **held** for an admin to credit or send back, never dropped. The welcome bonus is granted on the first credited deposit as before.
- **Withdrawals** (`WITHDRAWAL_PAYOUTS`, default `manual`): a request takes the Coins off the balance straight away (held) and waits in the admin panel. KYC and the bonus wagering rule are checked first; addresses are checked per network, and a casino deposit address is refused. The player can cancel while it waits. The admin sees the player's deposits, withdrawals, wagering, house result, balance and warnings (KYC, address used by other players, little wagering, new account), copies the address and amount, sends the crypto from their own wallet and clicks **Mark paid** with the transaction hash, or **Reject & refund** with a reason the player sees. Set `WITHDRAWAL_PAYOUTS=provider` later to pay out through the NOWPayments payout API instead (small ones automatically, within the caps below).
- **Security**: see [SECURITY.md](SECURITY.md) for what protects the money and the games, the server setup steps, and the rules for new code.
- **Ledger** (`src/ledger.js`): every balance change is an append-only transaction row. Money is integer cents of a Coin, never floats.
- **Provably fair** (`src/fair.js`): HMAC-SHA256(serverSeed, `clientSeed:nonce:round`). Players see the seed hash before betting, can set their client seed and rotate to reveal the old server seed.
- **Games** (`src/games/`), all settings in `src/config.js`:
  - Roulette: 15 slots (7 red, 7 black, 1 green). Pays 2x / 2x / 14x (6.7% house edge, ~6.2% after the jackpot contribution). Your spec said 12:1 for green: set `roulette.payout.green` to 12 for that (green RTP then drops to 80%).
    One shared wheel for everyone: 20s betting window, then the spin. Players can stack bets on several colors per round, and everyone's bets show under each color by first name and last initial. Each round has its own server seed (hash shown while betting, seed revealed after); result is HMAC-SHA256(serverSeed, `roulette:<roundId>:0`).
    Green jackpot: green 3 rounds in a row pays the pool to that round's green bets, split by stake. The pool starts at 100 Coins and grows by 0.5% of every roulette bet plus 0.05 Coins per round (all in `roulette.jackpot`). While a welcome bonus is active, red and black in the same round is blocked and the max bet applies to the whole round.
    The round loop runs inside the Node process, so run a single instance (no pm2 cluster mode).
  - Slots (`src/games/slots/`, `public/slots*.js`, `public/slot-*.js`): two original in-house slots sharing one set of controls (bet size selector, Normal / Fast / Turbo speed, spin button or space bar; click spin mid-animation to skip ahead), big / mega / epic win counters, and a paytable. The whole spin, free spins included, is settled server-side in one request from the provably fair float stream; the client only animates it. Bet history keeps a summary; `slots.replay()` recomputes any spin from a revealed seed. Every mode is tuned to 94% RTP (`npm run slots-rtp`), wins are capped per paid spin.
    - **Jelly Jamboree**: 5x3, 20 fixed lines, wild on reels 2-4. 3/4/5 scatters pay 2x/10x/50x and give 10/12/15 *Sticky Jam* free spins (every wild that lands stays until the end; 3+ scatters add 5). Max win 2,500x. Free spins about 1 in 205 spins.
    - **Cosmic Cascade**: 6x5 pays anywhere (8+ of a symbol), tumbles until nothing wins, star orbs 2x-500x multiply the spin's win. 4+ black holes give 15 free spins with a running multiplier (3+ add 5). *Bonus chance* bet (1.25x stake, about 2x the free-spins chance) and *bonus buy* (100x, not available while a bonus is active). Max win 5,000x. Free spins about 1 in 360 spins (1 in 180 with bonus chance).
    - **Midnight Carnival**: 6 reels whose heights change every spin (up to 4x6x6x6x6x3 = 15,552 ways, pays per way for 3-6 reels). Cursed cards on reels 2-5 flip into wilds carrying x2-x10, and wild multipliers on the same way multiply each other. 3/4/5/6 big tops give 8/10/12/15 *Midnight Show* free spins with full-height reels and sticky cursed wilds (3+ add 3). Three bonus buys: Midnight Show 100x, Grand Show 250x (starts with 1 cursed wild), Cursed Show 2,000x (starts with 3). Max win 66,666x. Free spins about 1 in 205 spins.
  - Crash: 6% house edge. Shared rounds like roulette: a 20 s betting window, the flight (multiplier = e^(0.00007 x ms), 2x at ~10 s), then the crashed screen for 5 s before the next window (`config.crash.bettingSeconds` / `crashedSeconds`). One bet per player per round; cash out live with the button or set an auto cash-out, which the server pays at its target. Each round has its own server seed, hashed while betting and revealed after the crash (crash point = HMAC-SHA256(seed, "crash:<roundId>:0")). The crash point never leaves the server while the round runs; the client long-polls `/api/games/crash/state?v=<version>`, which answers on every bet, cash-out, launch and crash. Autobet (count, on win / on loss reset or increase %, stop on profit / loss) runs in the browser.
  - Plinko: 8, 12 or 16 rows with easy / normal / hard risk, plus an Extreme mode (16 rows, 10,000x on each edge, 1 in 65,536). Every table is ~94% RTP (6% edge); tables live in `src/config.js`.
  - Dice: roll 0.00-99.99, bet over or under a target. Multiplier = 94 / win chance (6% edge), win chance 0.01%-98%.
  - Blackjack: standard payouts (wins 1:1, blackjack 3:2), dealer stands on all 17s, hit / stand / double / split once. Side bets: Perfect Pairs 25:1 / 12:1 / 4:1, 21+3 100:1 / 40:1 / 20:1 / 10:1 / 5:1.
  - Baccarat: standard punto banco third-card rules; player 1.89x, banker 1.84x, tie 9x (player/banker push on tie). Side bets: Player/Banker Pair 11:1, Either Pair 5:1, Perfect Pair 22:1 (150:1 both hands), Player/Banker Bonus (natural 1:1, win by 9 up to 30:1; a Player win by 4 pushes). Payouts live in `config.baccarat`; they're tuned for the infinite-deck card draw so every bet keeps a house edge.
- **House edge** is ~6% on every bet except the blackjack main bet. `npm run house-edge` recomputes each game's edge from `src/config.js` (exact math for the infinite-deck card games, not a simulation):

  | Game | Bet | House edge |
  |---|---|---|
  | Crash, Dice | any | 6.0% |
  | Slots | every mode (normal, bonus chance, bonus buy) | ~6.0%, simulated: `npm run slots-rtp` |
  | Plinko | every board | 5.8% to 6.2% |
  | Roulette | red / black / green | 6.7% (6.2% after jackpot contribution) |
  | Blackjack | main bet, perfect basic strategy | 0.6% (standard 1:1 / 3:2 payouts kept on purpose) |
  | Blackjack | Perfect Pairs / 21+3 | 5.8% / 6.4% |
  | Baccarat | Player / Banker / Tie | 6.1% / 6.1% / 14.1% |
  | Baccarat | Pairs / Either / Perfect / P Bonus / B Bonus | 7.7% / 11.2% / 7.7% / 6.4% / 9.3% |

  Bets that were already above 6% (Tie, pairs, Banker Bonus, roulette) were left alone.
- **Deposits** (`src/wallet.js`, `src/providers/payments.js`): user picks coin and Coins amount, gets an address and exact crypto amount from NOWPayments, and is credited when the signed IPN webhook reports `finished`. Credited exactly once; underpayments credit proportionally.
  Coins supported: BTC, ETH, USDT (TRC-20 and ERC-20), USDC, LTC, SOL, TRX, DOGE. Add more in `CURRENCIES`.
- **Withdrawals**: need approved KYC and no active bonus. The balance is debited immediately. Up to `WITHDRAWAL_AUTO_APPROVE_MAX` it is sent automatically through the NOWPayments payout API (JWT + automatic 2FA code); above that it waits in the Admin page for you to send or reject (rejected or failed payouts are refunded).
- **KYC** (`src/kyc.js`): manual. Users upload ID (front/back), proof of address and a selfie (JPG/PNG/PDF, type checked from the file bytes, 10 MB max), then submit. Files are encrypted with AES-256-GCM, stored outside the web root under random names, and only admins can open them. In the Admin page you approve, ask for more (user can re-upload) or reject, with a note the user sees. A vendor (Sumsub, Onfido, Veriff…) can replace this later by setting `users.kyc_status` from its webhook.
- **Profile page** (`public/account.js`, `src/profile.js`): tabs for Overview & stats (wagered, net profit, win rate, biggest win, best multiplier, per-game breakdown, recent bets), Account (preset or uploaded avatar, phone, password change that signs out other devices, log out other devices), Verification (KYC), Responsible gambling and Provably fair.
- **Responsible gambling** (`src/limits.js`): daily / weekly / monthly deposit limits on a rolling window (lowering applies at once, raising or removing waits `responsibleGambling.limitIncreaseDelayHours`), take a break (24h / 7d / 30d) and self-exclusion (6 months / 1 year / 5 years). Breaks and exclusions block bets and deposits but not withdrawals, and can't be shortened.
- **Bonuses page** (`#/bonuses`): active bonus progress and forfeit, the welcome offer with a calculator, how wagering works, the full rules, opt in/out before the first deposit, and bonus history.
- **Welcome bonus** (`src/bonus.js`): opt-in at signup (can be changed on the Bonuses page until the first deposit). 100% of the first deposit up to 100 Coins, 30x wagering on the bonus amount, 10 Coins max bet while active. Withdrawals are blocked until wagering is done or the bonus is forfeited. Blackjack counts 10% towards wagering (its edge is ~0.6%), every other game 100% (`welcomeBonus.wagerContribution`).

## Admin stats

Admins get a **Stats** button (`#/stats`) with tabs for Overview, Games, Players, Deposits & withdrawals and Bonuses.
Pick a date range (presets or from/to, UTC) and grouping (hour/day/week/month, or auto). Everything is in Coins.

- **Overview**: wagered, GGR (house win), NGR (GGR minus bonus cost), RTP, deposits, withdrawals, net deposits, signups, first-time depositors, plus live figures (player balances owed, pending reviews, open hands) and charts over time.
- **Games**: per-game rounds, players, wagered, paid out, GGR, RTP, average and max bet, player win rate, biggest wins. Click a game for its own charts, bet-size spread and top players. Grouped by the game id stored on each bet, so new games show up on their own.
- **Players**: sortable, searchable leaderboard with CSV download; click a player for lifetime and in-range totals, per-game split, and their bets, ledger, deposits, withdrawals and bonuses.
- **Deposits & withdrawals**: totals and charts by coin and status, success rate, top depositors, latest activity.
- **Bonuses**: granted, forfeited, net cost, wagering completion, active bonuses with progress.

Only settled bets count (an open blackjack hand is left out until it ends). The JSON behind it lives under `/api/admin/stats/*` and takes `from`, `to` and `bucket`.

## Accounts you need before going live

1. **Gambling licence** that covers every country you accept players from (see below).
2. **NOWPayments** merchant account (nowpayments.io). Tell them it is a licensed casino; they will want your licence and company documents. Then:
   - Create an API key and an IPN secret (Store settings).
   - Set up a payout wallet and enable payouts; whitelist your server's IP for the payout API.
   - If you turn on payout 2FA, put the authenticator secret in `NOWPAYMENTS_2FA_SECRET` so payouts can be confirmed automatically.
   - Ask NOWPayments to enable **re-deposits** (repeated payments to one address) on your account: permanent deposit addresses depend on it. In sandbox, send two payments to the same address and check both are credited before going live.
   - Sign up for their sandbox account too, and test everything in `MODE=sandbox` first.
3. A server with HTTPS (the webhooks must reach `PUBLIC_URL/api/webhooks/payments/deposit` and `/payout`).

## Before real money: legal checklist

- You are in Denmark. Offering online casino to **Danish residents** needs a licence from Spillemyndigheden; a Curaçao or Anjouan licence does not cover Denmark, so geo-block DK (and every other country your licence doesn't cover, such as the US, UK, France, Netherlands) unless you hold their licence.
- Most licences also require: AML policy and transaction monitoring, source-of-funds checks above thresholds, responsible gambling tools (deposit limits, cool-off, self-exclusion), terms & conditions, and a privacy policy (GDPR applies to the KYC files you store).
- Get a gambling lawyer to check this before launching; it's cheaper than a fine.

## Next steps worth doing

- WebSockets instead of long-polling for the shared Roulette and Crash tables.
- Country geo-blocking.
- PostgreSQL instead of SQLite once there's real traffic; email verification; password reset; Redis for rate limits if you run more than one instance.
- Blackjack split and insurance.
