# Running on Postgres (and on more than one server)

Out of the box the site keeps everything in one SQLite file (`casino.db`) and runs as one Node process. That is
still the simplest setup and nothing below is needed for it. To run several web servers behind a load balancer,
the site needs a database they can all share: Postgres.

## How the Postgres support works

- Set `DATABASE_URL` and the server uses Postgres instead of `casino.db`. Leave it empty and nothing changes.
- The app's SQL is the same for both databases. `src/pg/translate.js` rewrites the few SQLite-only bits
  (placeholders, `INSERT OR IGNORE`, `LIKE`, column types), and `src/pg/compat.sql` adds SQLite's date functions
  and two-argument `max()` / `min()` to Postgres, so dates are stored and compared exactly as before.
- Database calls stay synchronous (`src/pg/client.js`): a worker thread owns the connection and the main thread
  waits for each answer. A transaction therefore can never be interrupted halfway by other code in the same
  process, which is what the money code was written for.
- Every transaction (`tx()`) takes one Postgres advisory lock first. Transactions from all servers run one at a
  time, the same one-writer rule SQLite enforced on one server, so a bet can't land in a round that another server
  is settling at that moment. Reads never wait for it. Each balance change is one conditional
  `UPDATE users SET balance = balance + ? WHERE ... AND balance + ? >= 0`, so a balance can't go below zero.
- The ledger, audit log and settled bets stay append-only (Postgres triggers instead of SQLite ones).
- If the connection to Postgres is lost, the process exits and pm2 (or Docker) starts it again on a fresh
  connection. It never carries on with a half-finished transaction.

## Redis: live updates and rate limits across servers

Set `REDIS_URL` (for example `redis://127.0.0.1:6379`) on every server. Without it everything stays in memory,
which is right for one server.

- **Live updates** (`src/bus.js`): crash, coinflip, jackpot and chat answer long-polling browsers the moment
  something changes. A change on one server is published through Redis, so a browser waiting on another server
  wakes at once too. Each feed's version comes from one Redis counter, so versions mean the same on every server.
  New chat lines also reach `chat.onMessage()` listeners on every server.
- **Rate limits** (`src/security.js`): counters live in Redis, so a limit of 30 a minute is 30 across all
  servers, not 30 per server. If Redis is unreachable, each server falls back to its own in-memory counters.
- **Chat "online" count** is counted across all servers.
- **Logins** need nothing extra: sessions were already stored in the database (`user_sessions`), so any server
  accepts a player's cookie once they all share Postgres.

Redis being down never breaks a request; the site carries on with per-server live updates and limits until it
is back.

Running the tests on Postgres (each test file gets its own schema in that database):

```bash
TEST_DATABASE_URL=postgres://casino:casino@127.0.0.1:5432/casino_test npm run test:pg
# with Redis as well:
TEST_DATABASE_URL=postgres://casino:casino@127.0.0.1:5432/casino_test TEST_REDIS_URL=redis://127.0.0.1:6379 npm run test:pg
```

## Moving your server from casino.db to Postgres

These steps are for the setup in SECURITY.md (app in `/srv/casino/app`, pm2 process `casino`). If your pm2
process has another name (`pm2 ls` shows it), use that name instead. Plan about 15 minutes. The site is down from
step 4 to step 6.

**1. Install Postgres** (Ubuntu / Debian):

```bash
sudo apt update
sudo apt install -y postgresql
```

**2. Create the database and its user.** Pick a long password and keep it in your password manager.

```bash
sudo -u postgres psql -c "CREATE USER casino PASSWORD 'CHANGE-ME-long-random-password';"
sudo -u postgres psql -c "CREATE DATABASE casino OWNER casino TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';"
```

**3. Update the code** (once this change is merged):

```bash
cd /srv/casino/app
sudo -u casino git pull
sudo -u casino npm ci --omit=dev
```

**4. Stop the site** so nothing changes while it is copied:

```bash
sudo -u casino pm2 stop casino
```

**5. Copy everything into Postgres.** Add this line to `/srv/casino/app/.env`:

```
DATABASE_URL=postgres://casino:CHANGE-ME-long-random-password@127.0.0.1:5432/casino
```

then run:

```bash
cd /srv/casino/app
sudo -u casino node --env-file=.env scripts/migrate-to-postgres.js
```

It first writes a snapshot of `casino.db` next to it (`casino.db.before-postgres-<time>`) and copies from that.
It finishes with a check: row counts, every balance against the ledger, and the audit log chain. If anything is
off it keeps nothing in Postgres and says why; fix that and run it again. **casino.db is never changed or
deleted.**

**6. Start the site again.** pm2 has to pick up the new `.env`:

```bash
sudo -u casino pm2 restart casino --update-env
sudo -u casino pm2 logs casino --lines 20
```

The log should say `Database: Postgres (schema public)`. Log in, check your balance and bet history.

**Going back** (if something is wrong): remove the `DATABASE_URL` line from `.env` and run
`sudo -u casino pm2 restart casino --update-env`. The site is back on `casino.db` as it was at step 4. Anything
played on Postgres in between stays only in Postgres.

**Backups from now on:** `casino.db` no longer changes. Back up Postgres instead, for example every night:

```bash
sudo -u postgres pg_dump -Fc casino > /srv/casino/backups/casino-$(date +%F).dump
```

Keep `casino.db` and the snapshot until you are happy, then move them off the server (they hold player data).
