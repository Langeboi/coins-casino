const crypto = require('node:crypto');
const fs = require('node:fs');
const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const ledger = require('./ledger');
const audit = require('./audit');
const { MockPaymentProvider, NowPaymentsProvider } = require('./providers/payments');
const { SelfHostedProvider } = require('./providers/selfhosted');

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
for (const f of [config.DB_PATH, `${config.DB_PATH}-wal`, `${config.DB_PATH}-shm`]) if (fs.existsSync(f)) fs.chmodSync(f, 0o600);

// Tamper check on every start.
const led = ledger.audit(db), chain = audit.verify(db);
if (!led.ok) console.error('INTEGRITY ALERT: balances that do not match the ledger:', led.mismatches);
if (!chain.ok) console.error('INTEGRITY ALERT: audit log chain broken at row', chain.brokenAt);

const app = createApp({ db, payments });
if (app.locals.chainWatcher) app.locals.chainWatcher.start();
const server = app.listen(config.PORT, config.HOST, () => console.log(`FeatureSpins [${config.MODE} mode] on http://${config.HOST}:${config.PORT}`));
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
