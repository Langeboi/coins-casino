# Launch checklist

Do these in order. Keep the server stopped from step 2 to step 6.

## On the server

1. **Back up** the current database: `cp casino.db casino.db.before-launch` (SQLite), or `pg_dump` (Postgres, see docs/scaling.md). Store a copy off the server.
2. **Stop the site** (`pm2 stop coins`) and deploy this version (`git pull && npm ci`).
3. **Reset the play data** (SQLite only, so do it before moving to Postgres):
   ```bash
   node scripts/reset-site.js          # dry run: shows bots, bet history and the jackpot pool it will reset
   node scripts/reset-site.js --yes    # backup + reset; add --money as well if every balance is test money
   ```
   This removes the bots and all finished game history, and puts the roulette green jackpot back to 1,200 Coins.
4. **Move to Postgres** if you're running more than one server: `npm run migrate-to-postgres` (docs/scaling.md). New tables and the once-only ledger indexes come along automatically.
5. **Fill in `.env`** (see `.env.example`). Live mode refuses to start without:
   - `MODE=live`, `NODE_ENV=production`, `PUBLIC_URL=https://...`, `HOST=127.0.0.1`, `TRUST_PROXY=1`
   - `LICENSE_NUMBER`, `OPERATOR_NAME`, `OPERATOR_ADDRESS` (plus `LICENSOR` and `SUPPORT_EMAIL` for the Terms page)
   - `KYC_ENCRYPTION_KEY` (64 hex chars, a copy in your password manager)
   - `SMTP_URL` and `MAIL_FROM` for password-reset emails (Postmark, Mailgun, Amazon SES, Brevo...; set up SPF and DKIM on the domain)
   - `BLOCKED_COUNTRIES` from your licence, and `GEO_COUNTRY_HEADER=cf-ipcountry` if you're behind Cloudflare
   - your xpubs and `ETH_RPC_URL`; for real money, your own BTC/LTC indexer (`BTC_API`, `LTC_API`)
6. **Start** (`pm2 start coins`) and check the log has no `INTEGRITY ALERT`.
7. **Admin page checks**
   - Integrity card is green (balances, payments and audit log).
   - Deposit wallets: every chain says OK and its first address matches your own wallet app.
   - Promotions: the numbers saved there **override** `src/config.js`. If you ever saved the reload, race, rain, case or achievement settings, check them now; the lower reload cap in this release only applies to sections you never saved.
8. **Test with real money**: deposit the minimum in each coin you offer, watch it go confirming → credited (open its Timeline), request a withdrawal, pay it from your wallet and mark it paid with the hash. Then try a password reset to your own email.

## Payout settings in this release

| Setting | Before | Now |
|---|---|---|
| Weekly rakeback steps (share of the edge) | 5 / 7.5 / 10 / 12.5 / 15 / 20% | 3 / 4 / 5 / 6.5 / 8 / 10% |
| VIP tier rakeback boost | +0 to +5 points | +0 to +3 points |
| Level-up reward | 0.5-2% of the edge | 0.25-1% |
| Tier-up reward | 1% of the edge | 0.5% |
| Reload cap | 10% of last period's edge | 5% |
| Roulette jackpot drip | 0.60 Coins a round | 0.20 Coins a round, pool capped at 6,000 Coins |
| Worst case given back (Legend, top step, referred) | 38% of the edge | 24.5% |

Affiliate commission (10% of the edge), the deposit bonuses (100/50/75%, 45x) and race prizes are unchanged.

## Not covered by the code (talk to a lawyer or licence provider)

- **Gambling licence.** Real-money play needs one (Curaçao, Anjouan, Malta, Isle of Man, Kahnawake ...). The licence decides your blocked countries, terms, responsible-gambling rules and often a technical audit.
- **AML / KYC programme.** A written policy, a named compliance officer (MLRO), source-of-funds checks for larger players, and suspicious-activity reporting. The site's KYC is manual document review; most licensors also expect **sanctions and PEP screening**, which needs a vendor (Sumsub, Onfido, Veriff, ComplyAdvantage).
- **Crypto rules.** Depending on where the company sits, the crypto "travel rule" and VASP registration can apply to deposits and withdrawals.
- **RNG / game certification.** Some licensors want the provably fair RNG and the games' RTP certified by a test lab (GLI, iTech Labs, BMM).
- **Terms and privacy.** The pages on the site are generated from the real settings and are a solid draft, but have them reviewed. If you take EU players, GDPR applies (a data processing record, a privacy contact, data processing agreements with your vendors).
- **Company, bank and tax.** A company in the licence's jurisdiction, a bank or payment partner willing to work with gambling, and gaming-tax filings.
