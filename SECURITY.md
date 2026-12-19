# Security

This file has three parts: what the app does to stop cheating and theft, how to set up the server, and the rules every new feature must follow.

## 1. What protects the money and the games

**Game outcomes are decided only on the server.** The browser sends a bet (amount, colour, cash-out target, hit/stand). The server takes the stake, draws the result from the provably fair RNG and pays out, all in one database transaction. Nothing the browser sends can change a result.

- Server seeds are random 32 bytes and never leave the server while they are in use. Players only see their hash. Rotating reveals the old seed.
- An active blackjack hand never exposes the dealer's hidden card: the bet history only lists settled bets, and the live hand view masks it.
- Seeds can't be changed in the middle of a hand.
- Bet amounts must be plain numbers with at most 2 decimals (`1e5`, `0x10`, arrays and negatives are refused).

**Balances can't be double-spent or edited quietly.**

- Every balance change goes through `ledger.post()`, which runs inside a transaction and updates the balance with one conditional statement (`balance + x >= 0`), so it can never go negative, even with 100 bets at once.
- The `transactions` table (the ledger), the `audit_log` and settled `bets` are append-only: the database itself refuses UPDATE or DELETE on them.
- At every start, and on the Admin page, the app checks that every balance equals the sum of its ledger. If someone edits a balance in the database directly, it shows up as an **integrity alert**.
- The database allows only one ledger row per deposit credit, withdrawal debit, fee, refund and tip side (partial unique indexes), and refuses to change a credited deposit or a finished withdrawal (triggers). Every deposit and withdrawal is also reconciled against the ledger at start and on the Admin page. Details: [docs/deposits.md](docs/deposits.md).

**Withdrawals.**

- The checks (KYC, bonus) and the debit happen in one transaction, so two withdrawals at once can't both pass.
- Admin approval is claimed atomically: double-clicking "Send" or two admins at once sends the payout only once.
- If a payout fails in a way where the money might have left (timeout, provider error after it accepted the request), the withdrawal goes to **review** instead of being refunded. The admin checks NOWPayments and clicks "It was sent" or "It was not sent: refund". Only a clear "not sent" from the provider refunds automatically.
- Automatic payouts are capped: 500 Coins per withdrawal, 1,000 Coins per user per 24 hours, 5,000 Coins for the whole site per hour (env `WITHDRAWAL_AUTO_*`). Above a cap, the withdrawal waits for an admin. A stolen account or a bug can't drain the hot wallet.
- An admin can't approve their own withdrawal.
- Refunds (player cancel, admin reject, failed payout) re-check the withdrawal's status inside the refund transaction, so a cancel can't refund a withdrawal an admin has just started paying out.

**Self-hosted deposits (default).** The server holds only extended *public* keys and refuses private ones, so a hacked server can't spend deposited funds. Withdrawals are sent by hand from your own wallet. Payments are keyed by transaction and output, so re-reading the chain never credits twice. Ethereum payments are re-checked against a transaction receipt before crediting (reorg protection), and nothing is credited at a price older than 10 minutes. What you trust: the chain data source (use your own node/indexer for real money) and the integrity of `.env` (someone who can edit it could swap in their own xpub, so check the first address on the Admin page against your wallet after every deploy).

**NOWPayments deposits** (with `PAYMENT_PROVIDER=nowpayments`). Credited only from a signed NOWPayments webhook (HMAC-SHA512 with your IPN secret). The event must match the deposit we created (same price, same coin), and each deposit is credited once, so replaying a webhook does nothing. In play mode the fake signer uses a random secret per start, so nobody can forge play deposits from outside.

**Accounts.**

- Passwords: scrypt, minimum 10 characters. Login takes the same time whether or not the email exists.
- Brute force: 10 wrong passwords locks the account for 15 minutes; login is also rate limited per IP and per email.
- Password reset: a one-time link by email, valid 30 minutes, stored only as a SHA-256 hash, same answer whether or not the email exists, max 3 emails per account per hour; using it signs out every device.
- Sessions: random 256-bit tokens in an httpOnly, SameSite=Strict cookie (Secure over HTTPS). The database stores only a SHA-256 of the token, so a leaked database or backup can't be used to log in. "Log out other devices" is on the profile page.
- 2FA (authenticator app, TOTP): optional for players, **required for admins**. Secrets are encrypted at rest with `KYC_ENCRYPTION_KEY`, and a code can't be used twice.

**Admin area.** Opens only when the account is admin, has 2FA on and the current session logged in with a 2FA code. Admin sessions expire after 12 hours. You can only become admin from the server's shell (`npm run make-admin`), never through the website. Every admin action (KYC decisions, document views, withdrawal approvals/rejections) plus logins, failed logins and 2FA changes go to the **audit log**, which is hash-chained: removing or editing an entry breaks the chain and shows on the Admin page.

**Web attacks.**

- CSRF: SameSite=Strict cookies, plus every state-changing API call must come from our own origin (checked with `Origin` and `Sec-Fetch-Site`).
- XSS: strict Content-Security-Policy (`script-src 'self'`, no inline scripts), all user text escaped with `esc()`.
- Clickjacking blocked (`frame-ancestors 'none'`), `nosniff`, HSTS over HTTPS, `no-store` on API responses.
- Rate limits on signup, login, 2FA, deposits, withdrawals, uploads, games, webhooks and the API as a whole.
- SQL injection: every query uses bound parameters.

**KYC files.** Type detected from the file bytes (JPG/PNG/PDF only), 10 MB max, encrypted with AES-256-GCM, stored outside the web root under random names, readable only by admins, and served with a sandboxing CSP so a booby-trapped file can't run scripts. Every view is logged.

## 2. Server setup (do this before real money)

These steps assume Ubuntu 24.04 or Debian 12 and a domain pointing at the server. Replace `casino.example.com` with yours. Run them in order; keep your current SSH session open until you've confirmed the new login works.

### 2.1 SSH keys and no root login

On your own computer:

```bash
ssh-keygen -t ed25519            # if you don't have a key yet
ssh-copy-id root@YOUR_SERVER_IP
```

On the server, create your own admin user and lock SSH down:

```bash
adduser deploy
usermod -aG sudo deploy
rsync -a --chown=deploy:deploy ~/.ssh /home/deploy/
```

Edit `/etc/ssh/sshd_config` (or add `/etc/ssh/sshd_config.d/hardening.conf`):

```
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
```

Then `sudo systemctl restart ssh` and, **in a new terminal**, check `ssh deploy@YOUR_SERVER_IP` works before closing the old one.

### 2.2 Firewall and automatic security updates

```bash
sudo apt update && sudo apt install -y ufw fail2ban unattended-upgrades
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow OpenSSH
sudo ufw allow 80,443/tcp
sudo ufw enable                      # port 3000 is now closed to the internet
sudo dpkg-reconfigure -plow unattended-upgrades
sudo systemctl enable --now fail2ban # bans IPs that brute-force SSH
```

### 2.3 Run the app as its own user, not root

```bash
sudo adduser --system --group --home /srv/casino casino
sudo cp -r ~/coins-casino/. /srv/casino/app     # or git clone into /srv/casino/app
sudo chown -R casino:casino /srv/casino
sudo chmod 700 /srv/casino
```

Create `/srv/casino/app/.env` (owner `casino`, mode 600) from `.env.example`. At least:

```
MODE=sandbox            # live only once licensed
NODE_ENV=production
PUBLIC_URL=https://casino.example.com
HOST=127.0.0.1
TRUST_PROXY=1
DB_PATH=/srv/casino/data/casino.db
KYC_STORAGE_DIR=/srv/casino/data/kyc
KYC_ENCRYPTION_KEY=<64 hex chars>
```

Generate the key with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and **store a copy in your password manager**. Without it, KYC files and 2FA secrets can't be decrypted.

```bash
sudo -u casino mkdir -p /srv/casino/data
sudo chmod 600 /srv/casino/app/.env
```

Start it with pm2 as the `casino` user, in fork mode with **one instance** per server (to run several servers, see docs/scaling.md):

```bash
pm2 delete all                       # stop the copy running as root
sudo npm install -g pm2
sudo -u casino -H bash -c 'cd /srv/casino/app && npm ci --omit=dev && pm2 start src/server.js --name casino --node-args="--env-file=.env --disable-warning=ExperimentalWarning" && pm2 save'
sudo env PATH=$PATH pm2 startup systemd -u casino --hp /srv/casino
```

Log in to the site, then run `sudo -u casino -H bash -c 'cd /srv/casino/app && node --env-file=.env scripts/make-admin.js you@example.com'`, log in again and turn on 2FA on your profile page.

### 2.4 HTTPS with Caddy (automatic certificates)

```bash
sudo apt install -y caddy
```

`/etc/caddy/Caddyfile`:

```
casino.example.com {
	encode gzip
	reverse_proxy 127.0.0.1:3000
	request_body {
		max_size 11MB
	}
}
```

`sudo systemctl reload caddy`. Caddy gets and renews the Let's Encrypt certificate by itself. Visit `https://casino.example.com`.

(Prefer nginx? Use `proxy_pass http://127.0.0.1:3000;`, set `proxy_set_header X-Forwarded-For $remote_addr;` and `X-Forwarded-Proto $scheme`, `client_max_body_size 11m;`, and get a certificate with certbot.)

### 2.5 Backups

The whole state is the SQLite database, the KYC folder and the encryption key. Back up every night, encrypted, to somewhere that isn't this server (Backblaze B2, S3, Hetzner Storage Box...). Example with restic:

```bash
sudo apt install -y restic sqlite3
# one time: sudo -u casino restic -r <repo> init   (save the restic password in your password manager)
```

`/srv/casino/backup.sh` (owner casino, chmod 700):

```bash
#!/bin/sh
set -e
sqlite3 /srv/casino/data/casino.db ".backup '/srv/casino/data/backup.db'"   # safe while running
restic -r "$RESTIC_REPOSITORY" backup /srv/casino/data/backup.db /srv/casino/data/kyc
restic -r "$RESTIC_REPOSITORY" forget --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
```

Run it nightly with `sudo crontab -u casino -e` → `15 3 * * * RESTIC_REPOSITORY=... RESTIC_PASSWORD_FILE=/srv/casino/.restic-pass /srv/casino/backup.sh`. **Test a restore** once.

### 2.6 Keys and accounts

- NOWPayments: turn on 2FA for the dashboard login and for payouts, **whitelist only your server's IP** for the payout API, and keep the payout wallet topped up with only what a few days of withdrawals need (the rest in cold storage).
- Put every secret only in `.env` on the server and in your password manager. Never commit `.env` (it's in `.gitignore`), never paste keys in chat or tickets.
- If a key leaks: rotate it at NOWPayments immediately, then update `.env` and `pm2 restart casino`.
- Turn on 2FA for your GitHub, domain registrar, hosting account and email: any of them can be used to take over the site.

### 2.7 Keep watching

- Check the **Integrity** box on the Admin page. If it ever says PROBLEM FOUND, stop withdrawals (`WITHDRAWAL_AUTO_APPROVE_MAX=0`, restart) and investigate before anything else.
- `pm2 logs casino` shows `INTEGRITY ALERT`, `webhook rejected` and `payout failed` lines.
- Review the audit log weekly for logins and admin actions you don't recognise.

## 3. Rules for new code (games, pages, admin features)

1. **Money only moves through `ledger.post()` inside `tx()`.** Never `UPDATE users SET balance` directly. The tx callback must be synchronous: never `await` inside a transaction.
2. **The server decides every outcome.** Results come from `fair.nextRoll()` (seeded RNG), never from `Math.random()` and never from anything the browser sends. Validate every input: bet amounts with `parseAmount()`, choices against an allow-list.
3. **Never send secrets of a running round.** No server seed, no hidden cards, no crash point before the round is over. For a shared live crash round: compute the crash point at round start, keep it server-side, decide cash-outs by the server's clock, and only reveal the point after the crash.
4. **Claim state with a conditional update** (`UPDATE ... WHERE id = ? AND status = 'active'` and check `changes`), so double clicks and parallel requests act once.
5. **New admin endpoints go under `/api/admin`** (that's what enforces admin + 2FA) and must call `audit.log()` with who, what and the target. An admin balance adjustment must post a ledger row with a reason, and must not let an admin credit their own account.
6. **Front end:** no inline `<script>` or `onclick=""` (CSP blocks them); put user-provided text through `esc()` before `innerHTML`. External fonts, scripts or WebSocket hosts need the CSP in `src/security.js` updated.
7. **Add a rate limit** (`security.limit`) to any new endpoint that costs money, sends email or is expensive.
8. Run `npm test` before merging; `test/security.test.js` covers the attacks above.

## Reporting a problem

If you find a security issue, don't open a public issue. Email the owner directly.
