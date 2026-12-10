# Coins Casino

A crypto casino where every balance is shown in **Coins** (1 Coin ≈ 1 USD). Games: Roulette (red / black / green), Crash, Blackjack vs dealer, Baccarat. All results are provably fair.

## Run it

Needs Node 22.5+ (uses the built-in `node:sqlite`).

```bash
npm install
npm start            # http://localhost:3000, play mode
npm test
npm run make-admin -- you@example.com   # after signing up, gives that account the Admin page
```

## Modes

| MODE | Payments | Use |
|---|---|---|
| `play` (default) | Mock provider. Deposits get a "Simulate payment" button. | Local development and demos |
| `sandbox` | Real NOWPayments API, sandbox environment | Testing the real integration end to end |
| `live` | Real NOWPayments, production | Only after you hold a licence. Refuses to start without `LICENSE_NUMBER`, `KYC_ENCRYPTION_KEY`, an `https://` `PUBLIC_URL` and `NODE_ENV=production` |

Copy `.env.example` to `.env` and fill it in (load it with `node --env-file=.env src/server.js`).

## What's in it

- **Accounts**: signup asks for first/last name, email, password, date of birth (18+ enforced server-side), address, city, postal code, country, optional phone. Passwords hashed with scrypt; httpOnly SameSite session cookies.
- **Ledger** (`src/ledger.js`): every balance change is an append-only transaction row. Money is integer cents of a Coin, never floats.
- **Provably fair** (`src/fair.js`): HMAC-SHA256(serverSeed, `clientSeed:nonce:round`). Players see the seed hash before betting, can set their client seed and rotate to reveal the old server seed.
- **Games** (`src/games/`), all settings in `src/config.js`:
  - Roulette: 15 slots (7 red, 7 black, 1 green). Pays 2x / 2x / 14x (~93.3% RTP). Your spec said 12:1 for green: set `roulette.payout.green` to 12 for that (green RTP then drops to 80%).
  - Crash: 4% house edge, player sets an auto cash-out before the round.
  - Blackjack: 3:2 blackjack, dealer stands on all 17s, hit / stand / double.
  - Baccarat: standard punto banco third-card rules; player 2x, banker 1.95x, tie 9x (player/banker push on tie).
- **Deposits** (`src/wallet.js`, `src/providers/payments.js`): user picks coin and Coins amount, gets an address and exact crypto amount from NOWPayments, and is credited when the signed IPN webhook reports `finished`. Credited exactly once; underpayments credit proportionally.
  Coins supported: BTC, ETH, USDT (TRC-20 and ERC-20), USDC, LTC, SOL, TRX, DOGE. Add more in `CURRENCIES`.
- **Withdrawals**: need approved KYC and no active bonus. The balance is debited immediately. Up to `WITHDRAWAL_AUTO_APPROVE_MAX` it is sent automatically through the NOWPayments payout API (JWT + automatic 2FA code); above that it waits in the Admin page for you to send or reject (rejected or failed payouts are refunded).
- **KYC** (`src/kyc.js`): manual. Users upload ID (front/back), proof of address and a selfie (JPG/PNG/PDF, type checked from the file bytes, 10 MB max), then submit. Files are encrypted with AES-256-GCM, stored outside the web root under random names, and only admins can open them. In the Admin page you approve, ask for more (user can re-upload) or reject, with a note the user sees. A vendor (Sumsub, Onfido, Veriff…) can replace this later by setting `users.kyc_status` from its webhook.
- **Welcome bonus** (`src/bonus.js`): opt-in at signup. 100% of the first deposit up to 100 Coins, 30x wagering on the bonus amount, 10 Coins max bet while active. Withdrawals are blocked until wagering is done or the bonus is forfeited.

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
   - Sign up for their sandbox account too, and test everything in `MODE=sandbox` first.
3. A server with HTTPS (the webhooks must reach `PUBLIC_URL/api/webhooks/payments/deposit` and `/payout`).

## Before real money: legal checklist

- You are in Denmark. Offering online casino to **Danish residents** needs a licence from Spillemyndigheden; a Curaçao or Anjouan licence does not cover Denmark, so geo-block DK (and every other country your licence doesn't cover, such as the US, UK, France, Netherlands) unless you hold their licence.
- Most licences also require: AML policy and transaction monitoring, source-of-funds checks above thresholds, responsible gambling tools (deposit limits, cool-off, self-exclusion), terms & conditions, and a privacy policy (GDPR applies to the KYC files you store).
- Get a gambling lawyer to check this before launching; it's cheaper than a fine.

## Next steps worth doing

- Shared live rounds for Roulette and Crash over WebSockets (right now each spin/round is per player).
- Responsible gambling tools and country geo-blocking.
- PostgreSQL instead of SQLite once there's real traffic; email verification; 2FA for players; login rate limiting.
- Blackjack split and insurance.
