// Betting bots: fake players that play every game through the real HTTP API, so every feature is always
// exercised with players going at it. Play mode only (server.js never starts them in sandbox or live).
//
// Bot accounts are real rows in users with is_bot = 1. They can't log in (random password nobody knows), are
// funded and topped up through the ledger (type 'bot_credit'), and are left out of the admin stats, the house
// result, wager races, jackpot chat announcements and rain. Each bot gets a session made directly in the
// database and then only talks HTTP, exactly like a browser would.
//
// Started by server.js (BOTS, BOTS_MIN_BET, BOTS_MAX_BET, BOTS_PACE_MS) and by scripts/stress.js for load tests.
const crypto = require('node:crypto');
const auth = require('./auth');
const ledger = require('./ledger');
const { tx } = require('./db');

const GAMES = ['roulette', 'mega', 'crash', 'blackjack', 'surge', 'baccarat', 'dice', 'plinko', 'mines', 'limbo', 'towers', 'coinflip', 'jackpot'];
// Answers that are a normal part of play (round closed, already in, someone else got there first), not failures.
const EXPECTED = /closed|already have a bet|too late|wait for the next|no longer open|is full|finish your current|has not started|nothing in this round|joined this coinflip first|up to \d+ (entries|open)|not found/i;

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve();
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

// Creates (or reuses) `count` bot accounts and tops each one up to `fund` cents. Returns [{ id, name, token }].
// prefix keeps fleets apart: the built-in bots are bot-01.., scripts/stress.js uses stress-01...
function ensureBots(db, { count, fund, prefix = 'bot' }) {
  const out = [];
  for (let i = 1; i <= count; i++) {
    const n = String(i).padStart(2, '0');
    const email = `${prefix}-${n}@bots.featurespins.invalid`;
    const name = `${prefix[0].toUpperCase()}${prefix.slice(1)}${n}`;
    let u = db.prepare('SELECT id, balance, is_bot FROM users WHERE email = ?').get(email);
    if (u && !u.is_bot) throw new Error(`${email} exists but is not a bot account`);
    if (!u) {
      const id = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, wants_welcome_bonus, is_bot)
        VALUES (?, ?, ?, 'Bot', '1990-01-01', 'Bot street 1', 'Botville', '0000', 'DK', 0, 1)`)
        .run(email, auth.hashPassword(crypto.randomBytes(24).toString('hex')), name).lastInsertRowid);
      u = { id, balance: 0 };
    }
    if (u.balance < fund) tx(db, () => ledger.post(db, u.id, 'bot_credit', fund - u.balance, 'bot top-up'));
    out.push({ id: u.id, name, token: auth.createSession(db, u.id, { userAgent: 'featurespins-bot' }) });
  }
  return out;
}

// Takes the Coins back from every bot and ends their sessions. The accounts stay (bets and the ledger are
// append-only), marked as bots and left out of stats.
function retireBots(db) {
  const bots = db.prepare('SELECT id, balance FROM users WHERE is_bot = 1').all();
  tx(db, () => {
    for (const b of bots) if (b.balance > 0) ledger.post(db, b.id, 'bot_credit', -b.balance, 'bots retired');
    db.prepare('DELETE FROM user_sessions WHERE user_id IN (SELECT id FROM users WHERE is_bot = 1)').run();
  });
  return bots.length;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

// A fleet of bots playing against baseUrl. pace: [minMs, maxMs] pause between one bot's bets.
function createFleet({ db, baseUrl, prefix = 'bot', count = 150, minBet = 10, maxBet = 50, fund = 10_000_00, topUpBelow = 500_00, pace = [3000, 8000], games = GAMES, log = () => {} }) {
  const ctrl = new AbortController();
  const stats = { started: 0, bets: 0, skipped: 0, errors: 0, rateLimited: 0, byGame: {}, errorSamples: new Map(), latency: new Map() };
  let bots = [];
  let loops = [];

  const amount = () => (Math.round(rand(minBet, maxBet) * 100) / 100).toFixed(2);
  const gameStat = (g) => (stats.byGame[g] ||= { bets: 0, skipped: 0, errors: 0 });

  async function call(bot, method, path, body) {
    const t0 = performance.now();
    const res = await fetch(baseUrl + path, {
      method, signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(30_000)]),
      headers: { cookie: `sid=${bot.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    const key = `${method} ${path.replace(/\/\d+(?=\/|$)/g, '/:id').replace(/\?.*/, '')}`;
    if (!path.includes('/state')) { // long-polls wait on purpose: not latency
      const l = stats.latency.get(key) || [];
      if (l.length < 50_000) l.push(performance.now() - t0);
      stats.latency.set(key, l);
    }
    if (!res.ok) {
      const e = new Error(data.error || `HTTP ${res.status}`);
      e.status = res.status;
      e.route = key;
      throw e;
    }
    return data;
  }

  // One bet (or one full round) of a game. Returns once it is settled or handed to the shared round.
  const play = {
    async roulette(b) {
      await waitForBetting(b, '/api/games/roulette/state');
      return call(b, 'POST', '/api/games/roulette/bet', { color: Math.random() < 0.1 ? 'green' : pick(['red', 'black']), amount: amount() });
    },
    async mega(b) {
      await waitForBetting(b, '/api/games/mega/state');
      return call(b, 'POST', '/api/games/mega/bet', { pick: pick(['1', '1', '1', '3', '3', '5', '50']), amount: amount() });
    },
    dice: (b) => call(b, 'POST', '/api/games/dice', { direction: pick(['over', 'under']), target: (rand(10, 90)).toFixed(2), amount: amount() }),
    plinko: (b) => call(b, 'POST', '/api/games/plinko', { risk: pick(['easy', 'normal', 'hard']), rows: pick([8, 12, 16]), amount: amount() }),
    limbo: (b) => call(b, 'POST', '/api/games/limbo', { target: pick([1.5, 2, 3, 10, 100]), amount: amount() }),
    baccarat: (b) => {
      const bets = { [pick(['player', 'banker', 'tie'])]: amount() };
      if (Math.random() < 0.2) bets.playerPair = '1.00';
      return call(b, 'POST', '/api/games/baccarat', { bets });
    },
    async crash(b) {
      await waitForBetting(b, '/api/games/crash/state');
      const live = Math.random() < 0.3;
      const s = await call(b, 'POST', '/api/games/crash/bet', { amount: amount(), ...(live ? {} : { autoCashout: pick([1.2, 1.5, 2, 3, 10]) }) });
      if (!live) return;
      // Cash out by hand a little after launch, like a player watching the rocket.
      const wait = Math.max(0, (s.round?.bettingEndsAt ?? Date.now()) - (s.serverTime ?? Date.now())) + rand(500, 6000);
      await sleep(wait, ctrl.signal);
      if (!ctrl.signal.aborted) await call(b, 'POST', '/api/games/crash/cashout');
    },
    async blackjack(b) {
      let h = (await call(b, 'GET', '/api/games/blackjack')).hand;
      if (!h || h.status !== 'active') h = await call(b, 'POST', '/api/games/blackjack/start', { amount: amount(), ...(Math.random() < 0.15 ? { perfectPairs: '1.00' } : {}) });
      for (let i = 0; i < 12 && h.status === 'active'; i++) {
        const t = h.hands[h.activeHand ?? 0]?.total ?? h.playerTotal;
        const c = h.hands[h.activeHand ?? 0]?.cards || [];
        const action = h.insuranceOffered ? 'noinsurance'
          : h.canSplit && ['A', '8'].includes(c[0]?.rank) ? 'split'
          : h.canDouble && (t === 10 || t === 11) ? 'double'
          : t < 12 || (t < 17 && h.dealerTotal >= 7) ? 'hit' : 'stand';
        h = await call(b, 'POST', '/api/games/blackjack/action', { action });
      }
    },
    // Surge Blackjack: same simple strategy as blackjack, doubles a little more often with a charge to spend.
    async surge(b) {
      const cur = await call(b, 'GET', '/api/games/surge');
      let h = cur.hand;
      // A charge locks the next hand to a rebet of the same stake.
      if (!h || h.status !== 'active') h = await call(b, 'POST', '/api/games/surge/start', { amount: cur.charge ? (cur.charge.cap / 100).toFixed(2) : amount() });
      for (let i = 0; i < 12 && h.status === 'active'; i++) {
        const hand = h.hands[h.activeHand ?? 0];
        const t = hand.total, c = hand.cards;
        const action = h.canSplit && ['A', '8'].includes(c[0]?.rank) ? 'split'
          : h.canDouble && (t === 10 || t === 11 || (h.carryIn && t === 9)) ? 'double'
          : t < 12 || (t < 17 && h.dealerTotal >= 7) ? 'hit' : 'stand';
        h = await call(b, 'POST', '/api/games/surge/action', { action });
      }
    },
    mines: (b) => steps(b, 'mines', { mines: pick([1, 3, 5, 10]) }, 25),
    towers: (b) => steps(b, 'towers', { difficulty: pick(['easy', 'medium', 'hard']) }, (d) => ({ easy: 4, medium: 3, hard: 2 })[d.difficulty]),
    async coinflip(b) {
      const s = await call(b, 'GET', '/api/games/coinflip/state?v=-1');
      const theirs = s.open.filter((g) => !g.creator.mine && g.amount <= maxBet * 100);
      if (theirs.length && Math.random() < 0.6) return call(b, 'POST', `/api/games/coinflip/${pick(theirs).id}/join`);
      const g = await call(b, 'POST', '/api/games/coinflip', { side: pick(['heads', 'tails']), amount: amount() });
      // Leave it open for another bot a while, then call the house bot (or cancel, now and then).
      await sleep(rand(2000, 8000), ctrl.signal);
      const id = g.id ?? g.game?.id;
      if (id == null) return;
      await call(b, 'POST', `/api/games/coinflip/${id}/${Math.random() < 0.9 || ctrl.signal.aborted ? 'bot' : 'cancel'}`).catch((e) => { if (!EXPECTED.test(e.message)) throw e; });
    },
    jackpot: (b) => call(b, 'POST', '/api/games/jackpot/enter', { amount: amount() }),
  };

  // Shared rounds: wait (up to ~25 s) for the next betting window instead of betting into a closed round.
  // Crash's state is a long-poll that answers on every change; roulette and mega are polled once a second.
  async function waitForBetting(b, path) {
    let v = -1;
    for (let i = 0; i < 25 && !ctrl.signal.aborted; i++) {
      const s = await call(b, 'GET', `${path}?v=${v}`);
      if (s.round?.phase === 'betting' && (s.round.bettingEndsAt ?? Infinity) - s.serverTime > 300) return;
      v = s.version ?? v;
      if (s.version === undefined) await sleep(1000, ctrl.signal);
    }
  }

  // Mines / Towers: half the rounds tile by tile with a cash-out, half through the autobet endpoint.
  async function steps(b, game, setup, tiles) {
    const n = typeof tiles === 'function' ? tiles(setup) : tiles;
    const want = 1 + Math.floor(Math.random() * 3);
    const picks = game === 'mines' ? [...Array(n).keys()].sort(() => Math.random() - 0.5).slice(0, want) : Array.from({ length: want }, () => Math.floor(Math.random() * n));
    if (Math.random() < 0.5) return call(b, 'POST', `/api/games/${game}/auto`, { ...setup, amount: amount(), picks });
    const open = (await call(b, 'GET', `/api/games/${game}`)).round;
    let r = open && open.status === 'active' ? open : await call(b, 'POST', `/api/games/${game}/start`, { ...setup, amount: amount() });
    if (open && open.status === 'active') return call(b, 'POST', `/api/games/${game}/cashout`).catch(() => {});
    for (const p of picks) {
      r = await call(b, 'POST', `/api/games/${game}/pick`, { pick: p });
      if (r.status !== 'active') return;
    }
    await call(b, 'POST', `/api/games/${game}/cashout`);
  }

  async function botLoop(bot) {
    await sleep(rand(0, pace[1]), ctrl.signal); // spread the first bets out
    while (!ctrl.signal.aborted) {
      const game = pick(games);
      const gs = gameStat(game);
      stats.started++;
      try {
        await play[game](bot);
        stats.bets++; gs.bets++;
      } catch (e) {
        if (ctrl.signal.aborted) break;
        if (e.status === 429) stats.rateLimited++;
        else if (e.status && e.status < 500 && EXPECTED.test(e.message)) { stats.skipped++; gs.skipped++; }
        else if (/insufficient balance/i.test(e.message)) topUp(bot);
        else {
          stats.errors++; gs.errors++;
          const k = `${e.route || game}: ${e.status || ''} ${e.message}`.trim();
          stats.errorSamples.set(k, (stats.errorSamples.get(k) || 0) + 1);
          if (stats.errorSamples.get(k) === 1) log(`bot error ${k}`);
        }
      }
      if (Math.random() < 0.05) topUp(bot);
      await sleep(rand(pace[0], pace[1]), ctrl.signal);
    }
  }

  function topUp(bot) {
    try {
      tx(db, () => {
        const bal = ledger.balance(db, bot.id);
        if (bal < topUpBelow) ledger.post(db, bot.id, 'bot_credit', fund - bal, 'bot top-up');
      });
    } catch { /* busy: next time */ }
  }

  return {
    stats,
    get bots() { return bots; },
    start() {
      bots = ensureBots(db, { count, fund, prefix });
      stats.startedAt = Date.now();
      loops = bots.map((b) => botLoop(b));
      return bots;
    },
    // Stops the loops, waits for bets in flight and takes back any coinflips left open.
    async stop() {
      ctrl.abort();
      await Promise.allSettled(loops);
      stats.stoppedAt = Date.now();
      const left = db.prepare("SELECT g.id, g.creator_id FROM coinflip_games g JOIN users u ON u.id = g.creator_id WHERE g.status = 'open' AND u.is_bot = 1").all();
      for (const g of left) {
        const bot = bots.find((x) => x.id === g.creator_id);
        if (bot) await fetch(`${baseUrl}/api/games/coinflip/${g.id}/cancel`, { method: 'POST', headers: { cookie: `sid=${bot.token}` } }).catch(() => {});
      }
      for (const b of bots) auth.destroySession(db, b.token);
    },
    report() {
      const secs = ((stats.stoppedAt || Date.now()) - stats.startedAt) / 1000;
      const latency = [...stats.latency].map(([route, l]) => {
        const s = [...l].sort((a, b) => a - b);
        return { route, n: s.length, p50: +percentile(s, 50).toFixed(1), p95: +percentile(s, 95).toFixed(1), p99: +percentile(s, 99).toFixed(1), max: +s[s.length - 1].toFixed(1) };
      }).sort((a, b) => b.n - a.n);
      return {
        bots: bots.length, seconds: +secs.toFixed(1), bets: stats.bets, betsPerSecond: +(stats.bets / secs).toFixed(2),
        skipped: stats.skipped, rateLimited: stats.rateLimited, errors: stats.errors,
        errorSamples: Object.fromEntries(stats.errorSamples), byGame: stats.byGame, latency,
      };
    },
  };
}

// Money checks over the bot accounts: balance = sum of the ledger for every account, nobody below zero, and
// the bots' ledger since `since` (an SQLite datetime) matches their settled bets (payout - stake).
function checkConsistency(db, since, ids = null) {
  const audit = ledger.audit(db);
  const negative = db.prepare('SELECT COUNT(*) AS n FROM users WHERE balance < 0').get().n;
  const bot = ids ? `user_id IN (${ids.map(Number).join(',') || 'NULL'})` : 'user_id IN (SELECT id FROM users WHERE is_bot = 1)';
  const led = db.prepare(`SELECT COALESCE(SUM(amount), 0) AS n FROM transactions WHERE ${bot} AND created_at >= ? AND type != 'bot_credit'`).get(since).n;
  const bets = db.prepare(`SELECT COALESCE(SUM(payout - amount), 0) AS n, COUNT(*) AS c FROM bets WHERE ${bot} AND created_at >= ? AND status = 'settled'`).get(since);
  const active = db.prepare(`SELECT COUNT(*) AS n FROM bets WHERE ${bot} AND status = 'active'`).get().n;
  return {
    ledgerMatchesBalances: audit.ok, mismatches: audit.mismatches.length, negativeBalances: negative,
    botLedgerNet: led, botBetsNet: bets.n, settledBets: bets.c, openRounds: active,
    // Open rounds (a mines round left half way, a crash bet in the air) hold a stake with no settled bet yet.
    ledgerMatchesBets: led === bets.n,
  };
}

module.exports = { createFleet, ensureBots, retireBots, checkConsistency, GAMES };
