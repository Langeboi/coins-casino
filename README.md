# FeatureSpins

A crypto casino where every balance is shown in **Coins** (1 USD = 12 Coins, set by `COINS_PER_USD` in `src/config.js`). Games: Roulette (red / black / green), Mega Roulette (1x / 3x / 5x / 50x wheel), Crash, Plinko, Dice, Mines, Limbo, Towers, Blackjack vs dealer, Surge Blackjack (multipliers and a golden card), Baccarat, and PvP Coinflip and Jackpot. All results are provably fair.

## Run it

Needs Node 22.5+ (uses the built-in `node:sqlite`). Set `DATABASE_URL` to run on Postgres instead of the SQLite file, which is what running more than one server needs: see [docs/scaling.md](docs/scaling.md), including how to move an existing site over.

```bash
npm install
npm start            # http://localhost:3000, play mode
npm test
npm run make-admin -- you@example.com   # after signing up; then log in again and turn on 2FA (profile page) to open the Admin page
# Admin page: withdrawal requests and held deposits, search players and give/take Coins (logged in the ledger with your reason), review KYC
```

**Going live?** Follow [docs/launch-checklist.md](docs/launch-checklist.md). How deposits and withdrawals move, and what stops double spending: [docs/deposits.md](docs/deposits.md).

## Modes

| MODE | Payments | Use |
|---|---|---|
| `play` (default) | Mock provider. The deposit page gets a "Simulate payment" box. | Local development and demos |
| `sandbox` | Self-hosted deposits on the **test networks** (Bitcoin testnet4, Litecoin testnet, Ethereum Sepolia), or the NOWPayments sandbox with `PAYMENT_PROVIDER=nowpayments` | Testing the real integration end to end |
| `live` | Self-hosted deposits on mainnet (or NOWPayments production) | Only after you hold a licence. Refuses to start without `LICENSE_NUMBER`, `KYC_ENCRYPTION_KEY`, an `https://` `PUBLIC_URL` and `NODE_ENV=production` |

Copy `.env.example` to `.env` and fill it in (load it with `node --env-file=.env src/server.js`).

## What's in it

- **Accounts**: signup asks for first/last name, email, password, date of birth (18+ enforced server-side), address, city, postal code, country, optional phone. Passwords hashed with scrypt; httpOnly SameSite session cookies. Optional 2FA for players, required for admins.
- **Crypto deposits** (`src/wallet.js`, `src/providers/payments.js`): BTC, ETH, USDT (TRC-20 and ERC-20), USDC, LTC, SOL, TRX and DOGE through NOWPayments. Each player gets a **permanent deposit address per coin** (with QR code) the first time they open it. Anything sent there is credited automatically when NOWPayments reports it final, at the rate at that moment (NOWPayments' own fiat value when it sends one, otherwise its live rate). The deposit list shows each payment as soon as it's seen on chain, with confirmations and an explorer link. Deposit limits and breaks/self-exclusion still apply: no address is shown during a break, and money that arrives anyway (or goes over a limit, or is under `DEPOSIT_ADDRESS_MIN`) is **held** for an admin to credit or send back, never dropped. The welcome bonus is granted on the first credited deposit as before.
- **Your own currency on the deposit page** (`src/fx.js`): players pick from about 40 fiat currencies (EUR, DKK, GBP, SEK, NOK, CAD, AUD, JPY, ...) and the deposit calculator shows what to pay in that currency, how much crypto to send and the Coins they get, with quick-amount buttons. Everyone starts on USD and the choice is saved on the account. Exchange rates come from Coinbase (open.er-api.com as backup), cached for 10 minutes; if neither answers, built-in approximate rates are used and the page says so. Display only: deposits are still credited at the crypto's USD price when they confirm.
- **Withdrawals** (`WITHDRAWAL_PAYOUTS`, default `manual`): a request takes the Coins off the balance straight away (held) and waits in the admin panel. KYC and the bonus wagering rule are checked first, and the early-withdrawal fee (deposits not wagered 3x) has to be accepted; addresses are checked per network, and a casino deposit address is refused. The player can cancel while it waits. The admin sees the player's deposits, withdrawals, wagering, house result, balance and warnings (KYC, address used by other players, little wagering, new account), copies the address and amount, sends the crypto from their own wallet and clicks **Mark paid** with the transaction hash, or **Reject & refund** with a reason the player sees. Set `WITHDRAWAL_PAYOUTS=provider` later to pay out through the NOWPayments payout API instead (small ones automatically, within the caps below).
- **VIP tiers** (`src/vip.js`, `config.vip.perks`): the 8 level tiers (Unranked to Legend) come with perks: a rakeback boost of +0 to +3 points on the weekly share (on top of the 3-10% weekly rakeback steps), a level-up reward of 0.25-1% of the house edge on the bets made since the last level, and a tier-up bonus of 0.5% of the edge on everything bet in the tier before. Rewards are claimed from the balance menu; the Bonuses page shows every tier and its perks.
- **Referrals / affiliates** (`src/referrals.js`, `#/affiliates`): every player has a link (`/?ref=CODE`) and can pick a custom code. Referrers earn 10% of the house edge on every bet their referrals make, for life, claimable any time. Self-referral is refused for the same account, a shared IP or a shared address (`config.referrals`). All perks and commission are shares of the edge, so the house keeps at least 75.5% of it in the worst case (Legend on the top rakeback step, referred): 10 + 3 + 1 + 0.5 + 10 = 24.5%. (These were cut roughly in half for launch, from 38%.)
- **Payment timeline and reconciliation** ([docs/deposits.md](docs/deposits.md)): every step of every deposit and withdrawal (seen on chain, each confirmation, held, credited, dropped, sent, refunded) is an append-only row in `payment_events` with its source, shown under **Timeline** on the Admin payments page. The database allows one ledger row per deposit credit / withdrawal / refund, freezes finished payments, and the Integrity card checks every payment against the ledger.
- **Password reset** (`src/password-reset.js`, `src/mailer.js`): "Forgot your password?" emails a one-time link valid for 30 minutes (`SMTP_URL`; printed to the log in play mode). It signs the account out everywhere; 2FA still applies.
- **Blocked countries** (`BLOCKED_COUNTRIES`, `GEO_COUNTRY_HEADER`): refused at signup by the country entered, and by IP country (signup, login, deposits) when your proxy sends it. Withdrawals are never blocked.
- **Terms and Privacy** (`public/legal.js`, `#/terms`, `#/privacy`): built from the live config and the `OPERATOR_*` settings, linked from signup and the footer.
- **Security**: see [SECURITY.md](SECURITY.md) for what protects the money and the games, the server setup steps, and the rules for new code.
- **Ledger** (`src/ledger.js`): every balance change is an append-only transaction row. Money is integer cents of a Coin, never floats.
- **Coin rate** (`COINS_PER_USD`, `src/money.js`): 1 USD = 12 Coins. Every Coin amount in `src/config.js` (bet minimum, bonus caps, tip limits, level curve, rakeback steps, deposit/withdrawal limits) is sized for that rate, and the `WITHDRAWAL_*` / `DEPOSIT_ADDRESS_MIN` env values are Coin cents too. If you change the rate on a database that already has players, the next start rescales balances (one `rate_change` ledger row per player), active bonuses, levels, rakeback, deposit wagering, deposit limits, pending withdrawals and held deposits, and bets in progress, so they keep their USD value. Finished history keeps its original numbers.
- **Provably fair** (`src/fair.js`): HMAC-SHA256(serverSeed, `clientSeed:nonce:round`). Players see the seed hash before betting, can set their client seed and rotate to reveal the old server seed.
- **Games** (`src/games/`), all settings in `src/config.js`:
  - Roulette: 15 slots (7 red, 7 black, 1 green). Pays 2x / 2x / 14x (6.7% house edge, ~6.2% after the jackpot contribution). Your spec said 12:1 for green: set `roulette.payout.green` to 12 for that (green RTP then drops to 80%).
    One shared wheel for everyone: 10s betting window, 2.5s "Bets closing…" (no more bets, result not drawn yet), then the spin. The jackpot dots update when the wheel stops. Players can stack bets on several colors per round, and everyone's bets show under each color by first name and last initial. Each round has its own server seed (hash shown while betting, seed revealed after); result is HMAC-SHA256(serverSeed, `roulette:<roundId>:0`).
    Green jackpot: green 3 rounds in a row pays the pool to that round's green bets, split by stake. The pool starts at 1,200 Coins and grows by 0.5% of every roulette bet plus 0.20 Coins per round, and stops growing at 6,000 Coins until it is won (all in `roulette.jackpot`). `scripts/reset-site.js` puts it back to 1,200. While a welcome bonus is active, red and black in the same round is blocked and the max bet applies to the whole round.
    Bonus round (`roulette.bonus`): about 1 round in 150 is a bonus round where red and black pay 4x and green 36x (same wheel, same result formula). It stays secret while bets are open; when betting closes the table turns bright blue / white / gold (red / black / green) in a wave that washes across it, with a small "Bonus round" label. Long-run edge with bonus rounds: red/black 6.04%, green 5.69% (6.67% without), see `npm run house-edge`. The trigger is the round's second float (< 1/150) from HMAC-SHA256(serverSeed, `roulette:<roundId>:0`) and shows in the fairness verifier. Admins can make the next round a bonus round (admin page, or the button on the table); players still only see it once betting closes, it's marked admin-triggered on the table, in bet history and in the verifier, and the result still comes from the seed. The table shows how many spins it has been since the last bonus round.
    The round loop runs in one process: with several servers, the game-engine leader (docs/scaling.md). Don't use pm2 cluster mode.
  - Mega Roulette: a round wheel of 54 equal segments with a fixed pointer. Bet on 1x, 3x, 5x or 50x; a win pays the multiplier on top of the stake (1x returns 2x, 3x returns 4x, 50x returns 51x). Segments: 25 x 1x, 13 x 3x, 8 x 5x, 1 x 50x, 7 misses. House edge 7.4% / 3.7% / 11.1% / 5.6% (1x can't go much past half the wheel without paying back 100%+; `config.mega.counts` rebuilds the wheel from any counts).
    Shared rounds like roulette (10 s betting, 2.5 s closing, 14 s spin + result). Result = HMAC-SHA256(serverSeed, `mega:<roundId>:0`) -> segment index. The pointer is fixed; the wheel does one smooth slowdown onto the rolled segment, and about half the spins only just creep over the edge into the final colour. Where it rests inside the segment is seeded from the round hash (never from the multiplier), so every viewer sees the same spin.
  - CrashX (`crash` in the code): 6% house edge. The ship is our own stainless-steel rocket drawing. Shared rounds like roulette: the moment a round crashes the next one opens for bets, with the crashed screen and one 10 s countdown (`config.crash.bettingSeconds`), then the rocket launches (multiplier = e^(0.00007 x ms), 2x at ~10 s). One bet per player per round; cash out live with the button or set an auto cash-out, which the server pays at its target. Each round has its own server seed, hashed while betting and revealed after the crash (crash point = HMAC-SHA256(seed, "crash:<roundId>:0")). The crash point never leaves the server while the round runs; the client long-polls `/api/games/crash/state?v=<version>`, which answers on every bet, cash-out, launch and crash. Autobet (count, on win / on loss reset or increase %, stop on profit / loss) runs in the browser.
  - Plinko: 8, 12 or 16 rows with easy / normal / hard risk, plus an Extreme mode (16 rows, 10,000x on each edge, 1 in 65,536). Every table is ~94% RTP (6% edge); tables live in `src/config.js`.
  - Dice: roll 0.00-99.99, bet over or under a target. Multiplier = 94 / win chance (6% edge), win chance 0.01%-98%.
  - Mines (`src/games/mines.js`): 5x5 grid with 1-24 mines. Each gem raises the multiplier, cash out any time. Multiplier after k gems = 0.94 / P(k gems in a row), rounded down to 0.01x. Mine positions: float i picks one of the still-free tiles (`floor(f x remaining)`), drawn when the round starts.
  - Towers (`src/games/towers.js`): climb 9 rows, one pick per row. Easy 3 of 4 safe, Medium 2 of 3, Hard 1 of 2, Expert 1 of 3, Master 1 of 4. Multiplier after k rows = 0.94 / (safe / tiles)^k. Skulls are drawn per row the same way as mines.
  - Limbo (`src/games/limbo.js`): pick a target from 1.01x to 1,000,000x; result = 0.94 / (1 - f), rounded down to 0.01x. Win chance = 94% / target.
  - Mines and Towers keep one open round per game (`GET /api/games/{mines,towers}`, `POST .../start`, `.../pick`, `.../cashout`); autobet plays a whole round per request with `POST .../auto` and a list of picks. The shared round engine is `src/games/steps.js`. Multipliers are capped at 1,000,000x (`maxMultiplier` in `src/config.js`); reaching the cap cashes out.
  - Blackjack: standard payouts (wins 1:1, blackjack 3:2), dealer stands on all 17s, hit / stand / double / split once. Side bets: Perfect Pairs 25:1 / 12:1 / 4:1, 21+3 100:1 / 40:1 / 20:1 / 10:1 / 5:1.
  - Surge Blackjack (`src/games/surge.js`, `#/surge`): the same blackjack rules (no insurance or side bets) plus a 50% Surge fee on each round's bet. Before the deal, 1 to 4 of the six final totals (17, 18, 19, 20, 21, Blackjack) surge with a 2x / 3x / 5x / 8x / 12x / 25x multiplier. Win a hand on a surged total and the multiplier charges your next round. That round is locked to a rebet of the same stake (doubles and splits still allowed), and every winning hand pays the multiplier to 1. About 1 round in 250 deals a golden card among your first two: if that hand wins it pays 15 to 1. The surge and the golden card come from floats 0-11 of the bet's provably fair stream, cards from float 16 on, and the verifier shows both.
  - Baccarat: standard punto banco third-card rules; player 2x (even money), banker 1.95x (0.95:1), tie 9x (player/banker push on tie). Side bets: Player/Banker Pair 11:1, Either Pair 5:1, Perfect Pair 22:1 (150:1 both hands), Player/Banker Bonus (natural 1:1, win by 9 up to 30:1; a Player win by 4 pushes). Payouts live in `config.baccarat`; they're tuned for the infinite-deck card draw so every bet keeps a house edge.
  - **Coinflip (PvP)** (`src/games/coinflip.js`, `#/coinflip`): a player opens a game with a stake and heads or tails; anyone can join by matching it. The winner gets both stakes minus the **5% house cut** (`config.pvp.houseCut`), so 1.90x. The creator can press **Call bot** to have the house bot take the other side on the same terms instead of waiting (`config.coinflip.botAfterSeconds` can require a wait first, default 0), or **Cancel** for a refund. Up to 5 open games per player. Provably fair: each game's server seed hash is shown when it opens; result = first float of HMAC-SHA256(serverSeed, `<creatorClientSeed>:<joinerClientSeed>:<gameId>:0`), heads under 0.5 (the bot's client seed is `house`). The seed is revealed in the flip window.
  - **Jackpot (PvP)** (`src/games/jackpot.js`, `#/jackpot`): one shared pot. Every 0.01 Coin is a ticket, so your chance is your share of the pot. The round waits for **5 players** (`jackpot.minPlayers`), then counts down **60 s** while more join (up to 10 entries per player, 50 players). If 5 haven't joined **5 minutes** after the first entry (`jackpot.fallbackSeconds`), it draws straight away with whoever is in (2 or more; a lone player keeps waiting, and the next player to join starts a 10 s countdown). One ticket is drawn; its owner gets the pot minus the **5% house cut**, the wheel spins for 7 s and the next round opens. A lone player can take their Coins back until someone else joins. Provably fair: the round's server seed hash is public from the start; at the draw, entriesHash = SHA-256 of every entry (`id:userId:amount:clientSeed`, joined by `|`) and the winning ticket = floor(HMAC float of (serverSeed, `<entriesHash>:<roundId>:0`) x pot). Wins of 1,200+ Coins are announced in chat.
  - PvP stakes count towards bonus wagering, deposit wagering (3x), levels and rakeback (5% edge) **when the game is decided**, not when the stake goes in, so cancelled coinflips and taken-back jackpot entries never count. PvP is closed while a deposit bonus is active (`config.pvp.allowWithBonus`), because two accounts could otherwise pass bonus money to each other through a pot. The house's take from a PvP game shows in the admin stats as wagered minus paid out, like every other game.
- **House edge** is ~6% on every bet except the blackjack main bet. `npm run house-edge` recomputes each game's edge from `src/config.js` (exact math for the infinite-deck card games, not a simulation):

  | Game | Bet | House edge |
  |---|---|---|
  | Crash, Dice, Limbo | any | 6.0% |
  | Mines, Towers | any cash-out point | 6.0% (a hair more from rounding down to 0.01x) |
  | Coinflip, Jackpot (PvP) | any | 5.0% house cut of every pot |
  | Plinko | every board | 5.8% to 6.2% |
  | Roulette | red / black / green | 6.7% (6.2% after jackpot contribution) |
  | Mega Roulette | 1x / 3x / 5x / 50x | 7.4% / 3.7% / 11.1% / 5.6% |
  | Blackjack | main bet, perfect basic strategy | 0.6% (standard 1:1 / 3:2 payouts kept on purpose) |
  | Blackjack | Perfect Pairs / 21+3 | 5.8% / 6.4% |
  | Surge Blackjack | optimal play incl. the carried charge, of stake + fee (`npm run house-edge -- --surge`) | 3.97% (5.96% of the main stake) |
  | Baccarat | Player / Banker / Tie | 6.1% / 6.1% / 14.1% |
  | Baccarat | Pairs / Either / Perfect / P Bonus / B Bonus | 7.7% / 11.2% / 7.7% / 6.4% / 9.3% |

  Bets that were already above 6% (Tie, pairs, Banker Bonus, roulette) were left alone.
- **Deposits** (`src/wallet.js`, `src/providers/payments.js`): user picks coin and Coins amount, gets an address and exact crypto amount from NOWPayments, and is credited when the signed IPN webhook reports `finished`. Credited exactly once; underpayments credit proportionally.
  Coins supported: BTC, ETH, USDT (TRC-20 and ERC-20), USDC, LTC, SOL, TRX, DOGE. Add more in `CURRENCIES`.
- **Withdrawals**: need approved KYC and no active bonus. The balance is debited immediately. Up to `WITHDRAWAL_AUTO_APPROVE_MAX` it is sent automatically through the NOWPayments payout API (JWT + automatic 2FA code); above that it waits in the Admin page for you to send or reject (rejected or failed payouts are refunded).
- **KYC** (`src/kyc.js`): manual. Users upload ID (front/back), proof of address and a selfie (JPG/PNG/PDF, type checked from the file bytes, 10 MB max), then submit. Files are encrypted with AES-256-GCM, stored outside the web root under random names, and only admins can open them. In the Admin page you approve, ask for more (user can re-upload) or reject, with a note the user sees. A vendor (Sumsub, Onfido, Veriff…) can replace this later by setting `users.kyc_status` from its webhook.
- **Profile page** (`public/account.js`, `src/profile.js`): tabs for Overview & stats (wagered, net profit, win rate, biggest win, best multiplier, per-game breakdown, recent bets), Account (preset or uploaded avatar, phone, password change that signs out other devices, log out other devices), Verification (KYC), Responsible gambling and Provably fair.
- **Responsible gambling** (`src/limits.js`): daily / weekly / monthly deposit limits on a rolling window (lowering applies at once, raising or removing waits `responsibleGambling.limitIncreaseDelayHours`), take a break (24h / 7d / 30d) and self-exclusion (6 months / 1 year / 5 years). Breaks and exclusions block bets and deposits but not withdrawals, and can't be shortened.
- **Deposit bonuses** (`src/bonus.js`, `config.welcomeBonus`): the 1st, 2nd and 3rd deposits get a 100%, 50% and 75% match (`depositMatches`), each up to 1,200 Coins, min. deposit 120 Coins, **45x wagering**. Bonuses that overlap run together and bets clear the oldest first. Withdrawals are locked while any bonus is active; **forfeit** removes the bonus money and unlocks them.
- **Deposit wagering** (`src/turnover.js`, `config.depositWagering`): every deposit must be bet **3x** before it can be withdrawn for free. Withdrawing earlier is allowed but **15% of the un-wagered deposit part** is kept as a fee (`withdrawals.fee`, ledger type `withdrawal_fee`). The withdraw page quotes the fee live and the player has to confirm it (`acceptFee`); cancelled or rejected withdrawals refund the fee and restore the wagering. Losing a deposit doesn't carry its requirement over to the next one. Received tips count as deposits here, so gifting Coins to a second account can't skip the fee.
- **Live wagering bars** (`public/wagering.js`): a thin bar under the balance in the top bar, a section in the balance menu, and full bars on the Bonuses and Withdraw pages. They refresh after every balance change (`GET /api/wagering`).
- **Bonuses page** (`#/bonuses`): live wagering progress and forfeit, all three deposit bonuses with their status, a calculator, how bonus and deposit wagering work, the full rules, opt in/out, and bonus history.
- **Bet limits**: no maximum bet. Any stake from 1 Coin up to your balance is accepted (`MIN_BET` in `src/config.js`). `MAX_AMOUNT` (99,999,999.99 Coins) is only an overflow guard so stake x the biggest multiplier stays exact. The welcome bonus keeps its own max bet while it is active.
- **Live chat** (`src/chat.js`, `public/chat.js`): **off by default**: the panel shows "Coming soon" and chat rain shows "Forecast shows sunny days" (rain is off while chat is). Set `CHAT=1` to turn both on. When on: one room shown in a panel on the right of every page (collapsible, remembered per browser). Anyone can read; logged-in players can post. Messages are stored in SQLite and pushed by long-poll (`GET /api/chat?v=<version>`). Text is never turned into HTML: the server strips invisible / control characters and the browser renders with `textContent`. Anti-spam (all in `config.chat`): 200 characters max, 1.5 s between messages, 12 a minute, the same text twice within a minute refused, links blocked. Admins (with their 2FA session) see Delete and Mute 1h buttons on each message; both are audit-logged (`POST /api/admin/chat/:id/delete`, `POST /api/admin/chat/mute` with `{ userId, minutes, reason }`, `minutes: 0` unmutes).
  - **Adding bots**: `app.locals.chat.postAs({ name, text, kind: 'bot', avatar })` posts as a named bot (avatar is an avatar preset id like `rocket`); `kind: 'system'` posts a site announcement (e.g. big wins). Bot text goes through the same cleaning as player text. `app.locals.chat.onMessage(fn)` calls `fn(message)` for every new message, so a bot can react to players. Bot messages carry `kind: 'bot'` and the chat shows a BOT tag next to the name (one line in `public/chat.js`, `row()`).
  - **Tips**: players gift Coins with `/tip Name Amount` or by clicking a name in chat. Each tip is a `tip_sent` + `tip_received` ledger pair in one transaction and is announced in chat. The sender must be KYC verified, at least level 3, have no active bonus, and stay within 12-12,000 Coins per tip, 60,000 a day, one tip per 10 s and 20 an hour (all in `config.tips`, `src/tips.js`).
- **Welcome bonus** (`src/bonus.js`): opt-in at signup (can be changed on the Bonuses page until the first deposit). 100% of the first deposit up to 1,200 Coins, 45x wagering on the bonus amount, 120 Coins max bet while active. Withdrawals are blocked until wagering is done or the bonus is forfeited. Blackjack counts 10% towards wagering (its edge is ~0.6%), Surge Blackjack 50% (~4%), every other game 100% (`welcomeBonus.wagerContribution`).

## Betting bots and load tests

Bots are **off by default**. Set `BOTS=150` (play mode only) and the server starts 150 betting bots with itself (`src/bots.js`), so every feature runs with players going at it. Each bot has 10,000 Coins (topped back up below 500), bets 10-50 Coins every 3-8 s on a random game (roulette, mega, crash with auto and live cash-outs, blackjack, surge blackjack, baccarat, dice, plinko, mines, limbo, towers, coinflip, jackpot) through the real HTTP API with its own session, like a browser. That's roughly 27 bets a second in all.

- Settings: `BOTS` (count, default `0`: off, and any bot accounts' Coins are taken back), `BOTS_MIN_BET`, `BOTS_MAX_BET` (Coins), `BOTS_PACE_MS` (pause between one bot's bets, e.g. `1000-4000`).
- Never in sandbox or live mode, whatever the settings say.
- Bot accounts are flagged `users.is_bot`, can't log in, and are funded through the ledger (`bot_credit`). They are left out of every admin stat and the house result (GGR, players, signups, balances), the wager races and jackpot chat announcements. They do show at the shared tables and in the live bets feed as `Bot01 B.` and so on. Add `?bots=1` to `/api/admin/stats/users` to list them.
- From the server's own IP they skip the per-IP request limit (play mode only); per-player limits still apply.

**Removing the bots and resetting the stats** (`scripts/reset-site.js`): stop the server, then run it from the app folder. Without `--yes` it only shows what it would remove. With `--yes` it first writes a backup next to the database (`casino.db.before-reset-<time>`), then deletes every bot account and everything belonging to it, all finished game history (bets, rounds, finished coinflips, so My bets, admin stats, house result and race leaderboards start at zero), chat messages, rains and race results. Real accounts, balances, the ledger, deposits, withdrawals, bonuses, levels, KYC and the audit log stay, and so does anything still in play. `--money` also sets every balance to 0 and clears all money history (play-mode test data only).

```bash
pm2 stop coins
node --disable-warning=ExperimentalWarning scripts/reset-site.js          # dry run
node --disable-warning=ExperimentalWarning scripts/reset-site.js --yes    # backup + reset
pm2 start coins
```

**Load test** (on the server machine, from the app folder, while the site runs):

```bash
npm run stress                                   # 150 extra bots, fast pace (0.3-1.5 s), 2 minutes, then a report
npm run stress -- --bots 300 --duration 600 --pace 200-1000 --out report.json
npm run stress -- --games crash,roulette         # only some games
npm run stress -- --cleanup                      # take the Coins back from every bot account
```

Ctrl+C stops it cleanly. The report gives bets per second, skipped bets (round closed and the like), rate-limited and failed requests with samples, latency per route (p50 / p95 / p99 / max), and money checks: every balance equals its ledger, no negative balances, and the stress bots' ledger equals the result of their settled bets. It exits non-zero if anything is off. `test/bots.test.js` runs a short burst in `npm test`, so a change that breaks a game under load fails the tests.

## Promotions (rain, races, rewards)

All free rewards pay through `src/rewards.js`, one of two ways: **cash** (a `reward` ledger row that counts as a deposit for the 3x deposit wagering rule, like a received tip) or **bonus** (a bonus row with its own wagering, 45x by default, which locks withdrawals and applies the bonus max bet like a deposit bonus). Every claim is a row in `reward_claims` with a UNIQUE (player, kind, period), so double clicks pay once. Admins change the numbers on the Admin page (**Promotions** card); changes are saved in `reward_settings`, win over `src/config.js` and are audit-logged.

- **Chat rain** (`src/rain.js`): the house drops `rain.potCoins` every `rain.everyMinutes`; it stays open `rain.joinSeconds` and is split evenly between everyone who pressed **Join** in the chat. Joining needs level 2, 60 Coins wagered in the last 24 hours and a chat message in the last hour (all settings). Players can start a rain or add to the open one (the chat button or `/rain 100`): same rules as tipping (KYC, level 3, no active bonus, daily cap) and they can't catch a rain they put Coins into. Nobody joins: player Coins are returned. Admins can start one from the Admin page.
- **Wager races** (`src/races.js`, `#/races`): daily (ends 00:00 UTC) and weekly (Monday 00:00 UTC) leaderboards read straight from the bets table, so new games count automatically. Blackjack counts 10%, Surge Blackjack 50%. Prizes per place are in `config.races`; a race is paid once when it ends (also catches up after downtime). Admin accounts aren't ranked.
- **Promo codes** (`src/promos.js`): made on the Admin page with amount, bonus or cash, wagering, max uses, min level, KYC / deposit needed, expiry. One use per player; codes can be turned off. Redeeming is rate-limited so codes can't be guessed.
- **Reloads** (`#/rewards`): a daily and a weekly claim whose amount grows with level (`config.reload`), capped at 10% of the house edge on what the player wagered in the period before, so an idle account gets nothing and a reload never beats the house.
- **Daily free case**: one open per UTC day for players who deposited and reached level 1, drawn with the player's own provably fair seed (`fair.nextRoll`). Expected value with the default prizes is about 0.67 Coins a day.
- **Achievements** (`src/perks.js`): 14 milestones (first bet, wagering 1k to 1M, 10x / 100x / 1000x wins, every game played, race podium, rain catches...). Checked from existing tables when the page opens, so no hooks in the games. Rewards per achievement in `config.achievements.rewards` (0 = badge only).
- **Alt accounts**: rain, the daily case, reloads and promo codes can only be claimed by one account per IP, counting every IP an account has logged in from (`config.rewards.ipGuard`, on in sandbox and live, off in play mode where every test account is on one computer; force it with `REWARDS_IP_GUARD=1`).
- Admin stats count paid rewards in bonus cost / NGR (`reward` ledger type).

## Admin stats

Admins get a **Stats** button (`#/stats`) with tabs for Overview, Games, Players, Deposits & withdrawals and Bonuses.
Pick a date range (presets or from/to, UTC) and grouping (hour/day/week/month, or auto). Everything is in Coins.

- **Overview**: wagered, GGR (house win), NGR (GGR minus bonus cost), RTP, deposits, withdrawals, net deposits, signups, first-time depositors, plus live figures (player balances owed, pending reviews, open hands) and charts over time.
- **Games**: per-game rounds, players, wagered, paid out, GGR, RTP, average and max bet, player win rate, biggest wins. Click a game for its own charts, bet-size spread and top players. Grouped by the game id stored on each bet, so new games show up on their own.
- **Players**: sortable, searchable leaderboard with CSV download; click a player for lifetime and in-range totals, per-game split, and their bets, ledger, deposits, withdrawals and bonuses.
- **Deposits & withdrawals**: totals and charts by coin and status, success rate, top depositors, latest activity.
- **Bonuses**: granted, forfeited, net cost, wagering completion, active bonuses with progress.

Only settled bets count (an open blackjack hand is left out until it ends). The JSON behind it lives under `/api/admin/stats/*` and takes `from`, `to` and `bucket`.

## Self-hosted crypto deposits (default, no payment company)

The site generates a **unique deposit address per player per coin** from your own wallet's *extended public key*, watches the blockchains for payments, and credits Coins at the live price once a payment has enough confirmations. Players see the payment as "Confirming" within about a minute, get a "Deposit received" pop-up on any page when it's credited, and every deposit links to the blockchain explorer from the Transactions tab.

**The server only ever gets public keys.** The money lands in your wallet (hardware wallet, Electrum, Sparrow, MetaMask...). You see it there and send withdrawals from there, by hand, through the admin queue. If the server is hacked, nobody can take the deposited funds from it.

| Coin | Status | What you paste | Data source |
|---|---|---|---|
| **BTC** | Ready | `BTC_XPUB`: zpub (or xpub) of `m/84'/0'/0'`, native segwit `bc1…`. In Electrum: Wallet → Information → Master Public Key. Sparrow: Settings → Keystore. | `mempool.space` API, or your own mempool/electrs (`BTC_API`) |
| **LTC** | Ready | `LTC_XPUB`: zpub/Ltub of `m/84'/2'/0'` (Electrum-LTC) | `litecoinspace.org` API (`LTC_API`) |
| **DOGE** | Ready (slower checks) | `DOGE_XPUB`: xpub/dgub of `m/44'/3'/0'` | BlockCypher: free tier is ~100 requests/hour, so get a free `BLOCKCYPHER_TOKEN` |
| **ETH, USDT, USDC (ERC-20)** | Ready | `ETH_XPUB`: account xpub of `m/44'/60'/0'` (from a BIP39 tool or your hardware wallet's export). All three share the player's address. | Your own node or an RPC provider (`ETH_RPC_URL`, e.g. Alchemy/Infura free tier) |
| USDT (TRC-20), TRX | Not yet | Possible with the same approach (TronGrid API); next step if you want it | |
| SOL | Not possible this way | Solana keys can't derive child addresses from a public key, so per-player addresses would need private keys on the server | |

Setup:

1. Make a **new wallet just for the casino** in each coin (don't reuse your personal one). Write the seed down offline.
2. Copy each wallet's account-level extended public key into `.env` (see `.env.example`). Never paste a seed or a private key: the server refuses `xprv` keys.
3. Start the server. It prints the **first address of each chain**, and the Admin page shows it under *Deposit wallets*. It must be the first receive address in your wallet app. If it isn't, stop.
4. In `MODE=sandbox`, use testnet keys (tpub/vpub of `m/84'/1'/0'`), get free test coins from a faucet, and do a full deposit → credit → withdrawal round.

**Trade-offs to know:**

- **Gap limit.** Wallet apps stop looking after ~20 unused addresses in a row, and many players open an address without paying. If a payment doesn't show in Electrum or Sparrow, raise the gap limit there (Sparrow: Settings → Advanced; Electrum console: `wallet.change_gap_limit(200)`). The site credits it either way.
- **Ethereum funds end up spread over many addresses.** Each player's ETH/USDT/USDC sits on their own address. To move it, you need a little ETH for gas on each address, and USDT/USDC addresses need ETH sent to them first. That's fine at small scale. At volume, consider a sweeping tool or a smart-contract deposit setup.
- **ETH sent from inside a contract** (some exchanges and smart wallets) doesn't show up as a normal transaction, so the watcher can miss it. It's still in your wallet: credit the player by hand (Admin → give Coins, with the tx hash as the reason). USDT/USDC are always caught (Transfer events).
- **Public explorer APIs are trusted to tell the truth.** They never hold money, but a compromised or wrong API could report a payment that didn't happen. For real money, point `BTC_API`/`LTC_API` at your own mempool/electrs instance and use your own Ethereum node or a reputable RPC provider. Large deposits are still visible in your own wallet before you send any withdrawal.
- **Confirmations.** Defaults: BTC 2, LTC 6, DOGE 6, ETH 12 (`*_CONFIRMATIONS`). Raise them if you take big deposits. Before crediting, the watcher re-checks Ethereum payments against the chain, so a reorged transaction isn't credited.
- **Prices** come from Coinbase's public rates (CoinGecko as fallback) at the moment of crediting. If neither answers, crediting waits; it never uses a price older than 10 minutes.
- **Privacy.** Anyone with your xpub can see all your casino addresses and balances. Treat `.env` as secret, even though the xpub can't spend anything.
- Responsible-gambling rules still apply: during a break no address is shown, and money that arrives anyway, or over a deposit limit, is held for an admin.

`PAYMENT_PROVIDER=nowpayments` switches back to the NOWPayments gateway (needed only for automatic payouts, `WITHDRAWAL_PAYOUTS=provider`).

## Slots and live games (Casino menu)

The sidebar's **Casino** menu has **Slots** and **Live games** pages (`public/casino.js`, `src/casino.js`). They list Pragmatic Play's slots and live tables with our own illustrated thumbnails, and show "Coming soon" until a game provider is connected.

Real third-party games can't be copied or embedded on your own: Pragmatic Play (and every other studio) only licenses its games, and its official artwork, to licensed operators, through a direct contract or a **game aggregator** (for example Hub88, SoftSwiss Game Aggregator, Slotegrator, EveryMatrix). To turn the pages on:

1. Hold a gambling licence the studio accepts (Curaçao, Anjouan, Malta ...). Pragmatic Play also checks which countries you serve.
2. Sign with an aggregator and ask for Pragmatic Play (and whichever other studios you want) on your account. They send API docs, credentials and a staging environment.
3. Fill in `.env`: `CASINO_AGGREGATOR`, `CASINO_API_URL`, `CASINO_OPERATOR_ID`, `CASINO_API_SECRET`, plus `CASINO_FRAME_ORIGINS` (where game iframes load from) and `CASINO_IMAGE_ORIGINS` (their thumbnail CDN). Give them `PUBLIC_URL/api/webhooks/casino` as the wallet callback URL.
4. Adjust the three functions marked `ADAPTER` in `src/casino.js` (launch request, game list, wallet callback) to the aggregator's documented format. The money side is done: bets and wins go through the ledger, count toward bonus wagering (slots 100%, live 10%), VIP and deposit turnover, respect self-exclusion and the bonus max bet, and every wallet call is stored once by its transaction id so retries never pay twice.
5. As an admin, `POST /api/admin/casino/sync` pulls the aggregator's full game list with official thumbnails; it replaces the built-in list.

## Accounts you need before going live

1. **Gambling licence** that covers every country you accept players from (see below).
2. Self-hosted deposits: your own wallets (ideally a hardware wallet) and, for real money, your own Bitcoin/Litecoin indexer and an Ethereum RPC (see above). Or, only if you use `PAYMENT_PROVIDER=nowpayments`: a **NOWPayments** merchant account (nowpayments.io). Tell them it is a licensed casino; they will want your licence and company documents. Then:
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
- Email verification; password reset.
- Blackjack split and insurance.

## Look and feel

The site uses the "Slate Pro" layout: a left sidebar with the games, a top bar with the balance and wallet, the chat docked on the right, and on Roulette, Dice and Plinko a bet panel to the left of the game (it moves under the game on phones). Theme colours are CSS variables at the top of `public/styles.css`. The lobby (`public/lobby.js`) shows a public feed of the latest bets from `GET /api/bets/live` (names shown as "First L.").

Fonts are self-hosted in `public/fonts/` (Inter and Space Grotesk, both under the SIL Open Font License) because the CSP only allows fonts from the site itself.
