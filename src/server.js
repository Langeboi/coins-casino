const config = require('./config');
const { openDb } = require('./db');
const { createApp } = require('./app');
const crash = require('./games/crash');
const { MockPaymentProvider, NowPaymentsProvider } = require('./providers/payments');

function fail(msg) { console.error(msg); process.exit(1); }

if (!['play', 'sandbox', 'live'].includes(config.MODE)) fail(`Unknown MODE "${config.MODE}"`);
if (config.MODE === 'live') {
  if (!config.LICENSE_NUMBER) fail('Live mode needs LICENSE_NUMBER (your gambling licence). Refusing to start.');
  if (!/^[0-9a-f]{64}$/i.test(config.kyc.encryptionKey)) fail('Live mode needs KYC_ENCRYPTION_KEY (64 hex chars).');
  if (!config.PUBLIC_URL.startsWith('https://')) fail('Live mode needs PUBLIC_URL to be an https:// URL.');
  if (process.env.NODE_ENV !== 'production') fail('Live mode needs NODE_ENV=production (secure cookies).');
}

const payments = config.MODE === 'play' ? new MockPaymentProvider() : new NowPaymentsProvider(config.nowpayments);
const db = openDb(config.DB_PATH);
const app = createApp({ db, payments });
app.set('trust proxy', 1);
// Settle crash rounds whose player left mid-round (auto cash-outs pay, the rest lose at the crash point).
setInterval(() => { try { crash.sweep(db); } catch (e) { console.error('crash sweep:', e); } }, 1000).unref();
app.listen(config.PORT, () => console.log(`Coins casino [${config.MODE} mode] on http://localhost:${config.PORT}`));
