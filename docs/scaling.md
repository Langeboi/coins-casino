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

## The game engine: one leader, standbys that take over

The shared games (Roulette, Mega Roulette, Crash, Jackpot), chat rain, wager races, the blockchain watcher and
the play-mode bots must run in one process, or two servers would each settle the same round. `src/engine.js`
picks that process:

- Every server tries to take one Postgres advisory lock. The one that gets it is the **leader** and runs those
  loops. The others are **standbys**: they serve players (bets, cash-outs, chat, wallet) and don't drive rounds.
- The lock belongs to the leader's database connection. If the leader crashes, is stopped or loses the database,
  Postgres releases it and a standby takes over within `ENGINE_POLL_MS` (2 s by default; the test sees about 0.2 s
  with 300 ms). The round in progress is in the database, so the new leader carries on with it.
- Each round step runs in one transaction, so even if two servers stepped a round at the same moment, it would
  only be settled once.
- `ENGINE=off` makes a server web-only: it never leads. Useful for a server you want to keep light.
- `GET /api/health` answers `{"ok":true,"engine":"leader"|"standby","db":"pg"}`, for load balancer health checks.
- Server clocks must agree (rounds close at a timestamp): keep NTP on (`timedatectl` shows "System clock
  synchronized: yes" on Ubuntu).

With SQLite there is just one server, and it is always the leader, as before.

## Load balancer and several servers

`deploy/nginx.conf` is an nginx example for several app servers. No sticky sessions are needed: logins are in
Postgres and live updates go through Redis, so any server can answer any request. Long-polls hold a request for
up to 25 s, so `proxy_read_timeout` is 60 s.

Every app server needs:

- the same code version and the same `.env` (same `KYC_ENCRYPTION_KEY`, `DATABASE_URL`, `REDIS_URL`, payment keys);
- `TRUST_PROXY=1` and `HOST` set to an address nginx can reach (firewall port 3000 so only nginx can);
- **the same KYC files**: `KYC_STORAGE_DIR` must be shared storage (an NFS mount, or all app servers on one
  machine pointing at one folder). Uploaded documents are files, not database rows.

### Try it locally with Docker

```bash
docker compose up --build        # Postgres, Redis, 3 app servers, nginx: http://localhost:8080
docker compose up --build --scale app=5
curl localhost:8080/api/health   # run it a few times: one server says leader
docker kill coins-casino-app-1   # if that one is the leader, watch another take over
docker compose down -v           # stop and delete the test data
```

It runs in play mode with 20 bots and test passwords, so it is for trying things, not for production.

### Tests

`test/multinode.test.js` starts two real servers on one database and one Redis and checks that a login on one
works on the other, a crash bet on one wakes a long-poll on the other, rate limits count across both, exactly
one runs the engine, and killing it hands over to the other with the ledger intact. It runs with `npm run test:pg`
when `TEST_REDIS_URL` is set, and is skipped by plain `npm test`.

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

## Adding Redis and a second server

Do this after the Postgres move above has run for a while without problems.

**1. Redis** on the database machine (or its own):

```bash
sudo apt install -y redis-server
sudo systemctl enable --now redis-server
redis-cli ping            # PONG
```

Redis listens on 127.0.0.1 only by default. If the app servers are other machines, set `bind` to the LAN address
and a `requirepass` in `/etc/redis/redis.conf`, restart it, and use `redis://:PASSWORD@10.0.0.10:6379`.

**2. Postgres reachable from the other servers** (skip if every app server is on the same machine). In
`/etc/postgresql/16/main/postgresql.conf` set `listen_addresses = 'localhost,10.0.0.10'` (your LAN IP), and add to
`/etc/postgresql/16/main/pg_hba.conf`:

```
host  casino  casino  10.0.0.0/24  scram-sha-256
```

then `sudo systemctl restart postgresql`, and in each server's `.env` use that IP in `DATABASE_URL`.

**3. On every app server**, add to `.env`:

```
REDIS_URL=redis://127.0.0.1:6379
TRUST_PROXY=1
```

and restart: `sudo -u casino pm2 restart casino --update-env`. The log says either
`Game engine: this server is the leader` or `... standby`.

**4. A second app server:** set it up like the first (SECURITY.md, sections 2.1 to 2.3), copy the same `.env`, make
`KYC_STORAGE_DIR` a shared folder, and start it with pm2. Keep using fork mode with one process per server: to use
more CPU cores on one machine, start a second pm2 process on another port (`PORT=3001`) rather than cluster mode.

**5. nginx in front:** use `deploy/nginx.conf`, with one `server` line per app server, then
`sudo nginx -t && sudo systemctl reload nginx`. If you use Caddy instead, list the same addresses in
`reverse_proxy 10.0.0.11:3000 10.0.0.12:3000 { lb_policy least_conn }`.
