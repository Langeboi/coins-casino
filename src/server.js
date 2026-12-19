const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const ledger = require('./ledger');
const audit = require('./audit');
const { reconcile } = require('./reconcile');
const { MockPaymentProvider, NowPaymentsProvider } = require('./providers/payments');
const { SelfHostedProvider } = require('./providers/selfhosted');
const bots = require('./bots');
const { createEngine } = require('./engine');
const redis = require('./redis');

function fail(msg) { console.error(msg); process.exit(1); }

process.umask(0o077); // database, WAL and KYC files readable by this user only

if (!['play', 'sandbox', 'live'].includes(config.MODE)) fail(`Unknown MODE "${config.MODE}"`);
if (config.MODE !== 'play' && !/^[0-9a-f]{64}$/i.test(config.kyc.encryptionKey)) fail(`${config.MODE} mode needs KYC_ENCRYPTION_KEY (64 hex chars).`);
if (config.MODE === 'live') {
  if (!config.LICENSE_NUMBER) fail('Live mode needs LICENSE_NUMBER (your gambling licence). Refusing to start.');
  if (!config.PUBLIC_URL.startsWith('https://')) fail('Live mode needs PUBLIC_URL to be an https:// URL.');
  if (process.env.NODE_ENV !== 'production') fail('Live mode needs NODE_ENV=production (secure cookies).');
  if (process.getuid && process.getuid() === 0) fail('Live mode refuses to run as root. Run it as its own user (see SECURITY.md).');
  if (config.HOST !== '127.0.0.1' || !config.TRUST_PROXY) fail('Live mode needs HOST=127.0.0.1 and TRUST_PROXY=1 behind nginx/Caddy (see SECURITY.md).');
  if (!config.mail.smtpUrl) fail('Live mode needs SMTP_URL (and MAIL_FROM) so players can reset a forgotten password.');
  if (!config.operator.name || !config.operator.address) fail('Live mode needs OPERATOR_NAME and OPERATOR_ADDRESS (shown on the Terms and Privacy pages, required by every licence).');
  if (!config.geoCountryHeader) console.warn('WARNING: GEO_COUNTRY_HEADER is not set, so blocked countries are only checked against the country players type at signup.');
}
if (process.getuid && process.getuid() === 0) console.warn('WARNING: running as root. Create a separate user for the app (see SECURITY.md).');

// Play mode signs fake deposits with a random per-start secret, so nobody can forge them from outside.
let payments;
try {
  payments = config.MODE === 'play' ? new MockPaymentProvider(crypto.randomBytes(32).toString('hex'))
    : config.PAYMENT_PROVIDER === 'nowpayments' ? new NowPaymentsProvider(config.nowpayments) : new SelfHostedProvider(config.selfhosted);
} catch (e) { fail(`Payments: ${e.message}`); }
if (payments instanceof SelfHostedProvider) {
  if (config.withdrawals.payouts === 'provider') fail('WITHDRAWAL_PAYOUTS=provider needs PAYMENT_PROVIDER=nowpayments. Self-hosted withdrawals are sent from your own wallet.');
  console.log(`Self-hosted deposits on ${payments.net}net. First receive address per chain (must match your own wallet):`);
  for (const [chain, a] of Object.entries(payments.checkAddresses())) console.log(`  ${chain.toUpperCase()}: ${a}`);
  if (config.MODE === 'live') {
    for (const [chain, c] of Object.entries(config.selfhosted.chains)) {
      if (c.xpub && ['btc', 'ltc', 'doge'].includes(chain) && !c.api) console.warn(`WARNING: ${chain.toUpperCase()} deposits are read from a public API. For real money run your own indexer (see README).`);
    }
  }
}
const db = openDb(config.DB_PATH);
if (db.dialect === 'sqlite') {
  for (const f of [config.DB_PATH, `${config.DB_PATH}-wal`, `${config.DB_PATH}-shm`]) if (fs.existsSync(f)) fs.chmodSync(f, 0o600);
}
console.log(db.dialect === 'pg' ? `Database: Postgres (schema ${db.schema})` : `Database: SQLite file ${config.DB_PATH}`);

// Tamper check on every start.
const led = ledger.audit(db), chain = audit.verify(db);
if (!led.ok) console.error('INTEGRITY ALERT: balances that do not match the ledger:', led.mismatches);
if (!chain.ok) console.error('INTEGRITY ALERT: audit log chain broken at row', chain.brokenAt);
const rec = reconcile(db);
if (!rec.ok) console.error('INTEGRITY ALERT: deposits / withdrawals that do not match the ledger:', rec.problems);

// Shared rounds, rain, races, the blockchain watcher and bots run on one server only (src/engine.js).
const engine = createEngine(db);
if (db.dialect === 'pg' && !redis.enabled()) console.warn('WARNING: Postgres without REDIS_URL. Fine for one server; with several, live updates and rate limits stay per server (docs/scaling.md).');
const app = createApp({ db, payments, engine });
engine.onLeader(() => { if (app.locals.chainWatcher) app.locals.chainWatcher.start(); });
let fleet = null;
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`FeatureSpins [${config.MODE} mode] on http://${config.HOST}:${config.PORT}`);
  engine.start();
});
engine.onLeader(() => {
  // Betting bots: play mode only, on by default there (BOTS=0 turns them off). They run beside the engine.
  if (config.MODE === 'play' && config.bots.count > 0) {
    const [lo, hi] = config.bots.pace;
    fleet = bots.createFleet({ db, baseUrl: `http://127.0.0.1:${server.address().port}`, count: config.bots.count, minBet: config.bots.minBet, maxBet: config.bots.maxBet,
      fund: config.bots.fund, topUpBelow: config.bots.topUpBelow, pace: [lo || 3000, hi || lo || 8000], log: (m) => console.warn(m) });
    fleet.start();
    console.log(`${config.bots.count} betting bots playing (${config.bots.minBet}-${config.bots.maxBet} Coins a bet). BOTS=0 turns them off.`);
  } else if (config.MODE === 'play') {
    bots.retireBots(db);
  }
});
const shutdown = () => { engine.stop(); (fleet ? fleet.stop() : Promise.resolve()).finally(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); };
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    fail(`Port ${config.PORT} is already in use, so this copy did NOT start. Whatever already runs on that port (often pm2) keeps serving the code it started with.\n`
      + 'If pm2 runs the site, restart it instead of using npm start:  pm2 restart coins\n'
      + `Otherwise stop whatever uses port ${config.PORT} first, or start on another port: PORT=3001 npm start`);
  }
  throw e;
});
server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
