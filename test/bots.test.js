// Betting bots: a short burst on every game through the real HTTP API. Catches any feature that breaks with
// players going at it, and checks the bots stay out of the admin stats and the races.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-bots-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createStats } = require('../src/stats');
const { MockPaymentProvider } = require('../src/providers/payments');
const bots = require('../src/bots');

test('bots play every game without errors, the money adds up, and they stay out of stats and races', async () => {
  const db = openDb(path.join(tmp, 'b.db'));
  const app = createApp({ db, payments: new MockPaymentProvider('secret') });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const since = db.prepare("SELECT datetime('now', '-1 second') AS t").get().t;
  const fleet = bots.createFleet({ db, baseUrl: `http://127.0.0.1:${server.address().port}`, count: 12, pace: [20, 120] });
  try {
    fleet.start();
    assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_bot = 1 AND balance = 1000000').get().n, 12);
    await new Promise((r) => setTimeout(r, 6000));
    await fleet.stop();
    const r = fleet.report();
    assert.deepStrictEqual(r.errorSamples, {}, 'bot errors');
    assert.strictEqual(r.rateLimited, 0);
    // Games settled on the spot (shared rounds may still be running when the burst ends).
    for (const g of ['dice', 'plinko', 'limbo', 'baccarat', 'blackjack', 'surge', 'mines', 'towers', 'coinflip']) assert.ok(r.byGame[g]?.bets > 0, `${g} was played`);

    const c = bots.checkConsistency(db, since);
    assert.ok(c.ledgerMatchesBalances, 'every balance = its ledger');
    assert.strictEqual(c.negativeBalances, 0);
    assert.ok(c.settledBets > 50, `bets settled: ${c.settledBets}`);

    // Admin stats and races see none of it.
    const stats = createStats(db);
    const o = stats.overview({});
    assert.strictEqual(o.kpis.rounds, 0);
    assert.strictEqual(o.kpis.wagered, 0);
    assert.strictEqual(o.kpis.signups, 0);
    assert.strictEqual(o.live.players_total, 0);
    assert.strictEqual(stats.games({}).games.length, 0);
    assert.strictEqual(stats.users({}).total, 0);
    assert.strictEqual(stats.users({ bots: '1' }).total, 12);
    assert.strictEqual(app.locals.races.standings(0, Date.now() + 60_000).length, 0);

    // Retiring takes every Coin back and ends the sessions; the ledger still adds up.
    bots.retireBots(db);
    assert.strictEqual(db.prepare('SELECT COALESCE(SUM(balance), 0) AS n FROM users WHERE is_bot = 1').get().n, 0);
    assert.ok(bots.checkConsistency(db, since).ledgerMatchesBalances);
  } finally {
    await fleet.stop().catch(() => {});
    server.close();
    server.closeAllConnections?.();
    for (const t of ['roulette', 'mega', 'crash', 'jackpot', 'rain', 'races']) app.locals[t]?.stop?.();
  }
});
