// Self-hosted deposits: HD address derivation, the blockchain watcher and crediting, against a fake chain.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { mnemonicToSeedSync } = require('@scure/bip39');
const { HDKey } = require('@scure/bip32');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-self-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const ledger = require('../src/ledger');
const { SelfHostedProvider } = require('../src/providers/selfhosted');
const { createHdWallet, ENCODERS } = require('../src/chain/hd');
const { units } = require('../src/chain/watcher');

// The standard test seed ("abandon ... about"). Only its PUBLIC account keys go to the server.
const root = HDKey.fromMasterSeed(mnemonicToSeedSync('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'));
const xpub = (p) => root.derive(p).publicExtendedKey;
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

test('HD derivation matches the published test vectors', () => {
  assert.strictEqual(createHdWallet(xpub("m/84'/0'/0'"), ENCODERS.p2wpkh('bc')).address(0), 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'); // BIP84
  assert.strictEqual(createHdWallet('zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs', ENCODERS.p2wpkh('bc')).address(1), 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
  assert.strictEqual(createHdWallet(xpub("m/44'/60'/0'"), ENCODERS.evm()).address(0), '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  assert.strictEqual(createHdWallet(xpub("m/84'/2'/0'"), ENCODERS.p2wpkh('ltc')).address(0), 'ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh');
  assert.strictEqual(createHdWallet(xpub("m/44'/3'/0'"), ENCODERS.p2pkh(0x1e)).address(0), 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC');
  assert.throws(() => createHdWallet(root.derive("m/84'/0'/0'").privateExtendedKey, ENCODERS.p2wpkh('bc')), /PRIVATE/);
  assert.throws(() => createHdWallet('xpub-nonsense', ENCODERS.p2wpkh('bc')), /extended public key/);
  assert.strictEqual(units(123456789n, 8), '1.23456789');
  assert.strictEqual(units(10n ** 18n, 18), '1');
  assert.strictEqual(units(2500000n, 6), '2.5');
});

// ------------------------------------------------------------------ fake blockchain + price API
const chain = { btcTip: 800000, btcTxs: {}, ethHead: 1000, blocks: {}, logs: [], receipts: {}, prices: { BTC: 50000, ETH: 2000, USDC: 1, LTC: 80 }, priceDown: false };
const calls = [];
async function http(url, opts = {}) {
  calls.push(url);
  if (url.startsWith('https://api.coinbase.com')) {
    if (chain.priceDown) throw new Error('down');
    return { data: { rates: Object.fromEntries(Object.entries(chain.prices).map(([k, v]) => [k, String(1 / v)])) } };
  }
  if (url.startsWith('https://api.coingecko.com')) throw new Error('down');
  if (url === 'https://mempool.space/api/blocks/tip/height') {
    if (chain.btcTip === undefined) throw new Error('mempool.space unreachable');
    return chain.btcTip;
  }
  let m = /^https:\/\/mempool\.space\/api\/address\/(\w+)\/txs$/.exec(url);
  if (m) return chain.btcTxs[m[1]] || [];
  if (url.startsWith('https://litecoinspace.org/api')) return url.endsWith('height') ? 1 : [];
  if (url === 'http://eth.test') {
    const { method, params } = opts.body;
    if (method === 'eth_blockNumber') return { result: '0x' + chain.ethHead.toString(16) };
    if (method === 'eth_getBlockByNumber') return { result: chain.blocks[Number(params[0])] || { transactions: [] } };
    if (method === 'eth_getLogs') {
      const f = params[0], lo = Number(f.fromBlock), hi = Number(f.toBlock);
      return { result: chain.logs.filter((l) => Number(l.blockNumber) >= lo && Number(l.blockNumber) <= hi && f.topics[2].includes(l.topics[2])) };
    }
    if (method === 'eth_getTransactionReceipt') return { result: chain.receipts[params[0]] || null };
  }
  throw new Error('unexpected ' + url);
}

let server, base, db, provider, watcher;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  provider = new SelfHostedProvider({
    testnet: false, pollSeconds: 20, idleCheckMinutes: 10,
    chains: {
      btc: { xpub: xpub("m/84'/0'/0'"), api: '', confirmations: 2 },
      ltc: { xpub: xpub("m/84'/2'/0'"), api: '', confirmations: 6 },
      doge: { xpub: '', api: '' },
      eth: { xpub: xpub("m/44'/60'/0'"), rpc: 'http://eth.test', confirmations: 12 },
    },
  }, { http });
  const app = createApp({ db, payments: provider });
  watcher = app.locals.chainWatcher;
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
let n = 0;
async function newUser(c) {
  const email = `s${++n}@x.dk`;
  await c('/api/signup', { method: 'POST', body: { firstName: 'Sam', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Aalborg', postalCode: '9000', country: 'DK', acceptTerms: true, welcomeBonus: false } });
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

test('provider config: only configured chains are offered, ETH needs an RPC', async () => {
  const codes = (await (await fetch(base + '/api/config')).json()).currencies.map((c) => c.code);
  assert.deepStrictEqual(codes, ['BTC', 'LTC', 'ETH', 'USDT-ERC20', 'USDC']);
  assert.throws(() => new SelfHostedProvider({ testnet: false, chains: { eth: { xpub: xpub("m/44'/60'/0'"), rpc: '' } } }), /ETH_RPC_URL/);
  assert.throws(() => new SelfHostedProvider({ testnet: false, chains: { btc: { xpub: '' } } }), /at least one/);
  const t = new SelfHostedProvider({ testnet: true, chains: { btc: { xpub: root.derive("m/84'/1'/0'").publicExtendedKey, confirmations: 1 } } }, { http });
  assert.match(t.deriveAddress('BTC', 0), /^tb1q/);
});

test('each player gets their own address; ETH, USDT and USDC share one', async () => {
  const a = client(), b = client();
  await newUser(a); await newUser(b);
  const a1 = (await a('/api/wallet/address/BTC')).data, b1 = (await b('/api/wallet/address/BTC')).data;
  assert.strictEqual(a1.address, 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  assert.strictEqual(b1.address, 'bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g');
  assert.strictEqual((await a('/api/wallet/address/BTC')).data.address, a1.address);
  assert.strictEqual(Math.round(a1.rateUsd), 50000);
  const e1 = (await b('/api/wallet/address/ETH')).data.address;
  assert.strictEqual(e1, '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'); // first ETH index, whoever asks first
  assert.strictEqual((await b('/api/wallet/address/USDC')).data.address, e1);
  assert.notStrictEqual((await a('/api/wallet/address/ETH')).data.address, e1);
  assert.strictEqual((await a('/api/wallet/address/DOGE')).status, 400); // not configured
});

test('bitcoin: seen in the mempool, confirmed, credited once at the live price', async () => {
  const c = client();
  const u = await newUser(c);
  const addr = (await c('/api/wallet/address/BTC')).data.address;
  const since = (await c('/api/wallet/updates')).data.serverTime;
  const tx = (status) => [{ txid: 'aa'.repeat(32), status, vout: [{ scriptpubkey_address: 'bc1qsomeoneelse', value: 5000 }, { scriptpubkey_address: addr, value: 200000 }] }];
  chain.btcTxs[addr] = tx({ confirmed: false });
  await watcher.runOnce();
  let d = (await c('/api/wallet')).data.deposits[0];
  assert.deepStrictEqual([d.status, d.confirmations, d.crypto_paid, d.tx_hash], ['confirming', 0, '0.002', 'aa'.repeat(32)]);
  const upd = (await c(`/api/wallet/updates?since=${encodeURIComponent(since)}`)).data;
  assert.strictEqual(upd.deposits[0].status, 'confirming');
  assert.strictEqual(ledger.balance(db, u.id), 0);

  chain.btcTxs[addr] = tx({ confirmed: true, block_height: chain.btcTip }); // 1 confirmation
  await watcher.runOnce();
  assert.strictEqual(ledger.balance(db, u.id), 0);
  chain.btcTip += 1; // 2 confirmations
  await watcher.runOnce();
  assert.strictEqual(ledger.balance(db, u.id), 1_200_00); // 0.002 BTC * 50,000 USD = 100 USD = 1,200 Coins
  chain.btcTip += 5;
  await watcher.runOnce(); // later rounds don't credit again
  assert.strictEqual(ledger.balance(db, u.id), 1_200_00);
  d = (await c('/api/wallet')).data.deposits[0];
  assert.deepStrictEqual([d.status, d.coins_credited], ['credited', 1_200_00]);
  const t = (await c('/api/wallet')).data.transactions.find((x) => x.type === 'deposit');
  assert.deepStrictEqual([t.currency, t.txHash, t.cryptoAmount], ['BTC', 'aa'.repeat(32), '0.002']);
  assert.ok(ledger.audit(db).ok);
});

test('ethereum: native ETH and USDC transfers, reorg check before crediting', async () => {
  const c = client();
  const u = await newUser(c);
  const addr = (await c('/api/wallet/address/ETH')).data.address;
  const topic = '0x' + addr.slice(2).toLowerCase().padStart(64, '0');
  await watcher.runOnce(); // sets the block cursor
  chain.blocks[chain.ethHead + 1] = { transactions: [{ hash: '0xe1', to: addr.toLowerCase(), value: '0x' + (5n * 10n ** 16n).toString(16) }, { hash: '0xe0', to: '0x0000000000000000000000000000000000000001', value: '0x1' }] };
  chain.logs.push({ address: USDC.toLowerCase(), topics: [TRANSFER, '0x' + '0'.repeat(64), topic], data: '0x' + (250n * 10n ** 6n).toString(16), blockNumber: '0x' + (chain.ethHead + 1).toString(16), transactionHash: '0xu1', logIndex: '0x3' });
  chain.ethHead += 1;
  await watcher.runOnce();
  let deps = (await c('/api/wallet')).data.deposits;
  assert.deepStrictEqual(deps.map((d) => [d.currency, d.crypto_paid, d.status, d.confirmations]).sort(), [['ETH', '0.05', 'confirming', 1], ['USDC', '250', 'confirming', 1]]);
  // 12 confirmations: the USDC transfer's receipt is fine, the ETH one has vanished (reorg) -> not credited
  chain.ethHead += 11;
  chain.receipts['0xu1'] = { status: '0x1', blockNumber: '0x' + (chain.ethHead - 11).toString(16) };
  await watcher.runOnce();
  assert.strictEqual(ledger.balance(db, u.id), 3_000_00); // 250 USDC
  deps = (await c('/api/wallet')).data.deposits;
  assert.deepStrictEqual(deps.find((d) => d.currency === 'ETH').status, 'confirming');
  // It comes back in a later block and confirms
  chain.ethHead += 15;
  chain.receipts['0xe1'] = { status: '0x1', blockNumber: '0x' + (chain.ethHead - 13).toString(16) };
  await watcher.runOnce();
  assert.strictEqual(ledger.balance(db, u.id), 3_000_00 + 1_200_00); // 0.05 ETH * 2,000 USD
  assert.ok(db.prepare("SELECT 1 FROM deposit_addresses WHERE user_id = ? AND currency = 'USDC'").get(u.id)); // created on first USDC deposit
  // Admin view of the watcher
  const st = watcher.status().find((x) => x.chain === 'eth');
  assert.deepStrictEqual([st.checkAddress, st.error], ['0x9858EfFD232B4033E47d90003D41EC34EcaEda94', null]);
});

test('a chain API error is reported and does not stop the others', async () => {
  const c = client();
  await newUser(c);
  const addr = (await c('/api/wallet/address/BTC')).data.address;
  chain.btcTxs[addr] = null;
  const orig = chain.btcTip;
  chain.btcTip = undefined; // makes the tip call fail below
  await watcher.runOnce();
  chain.btcTip = orig;
  const s = watcher.status();
  assert.strictEqual(s.find((x) => x.chain === 'btc').error, 'mempool.space unreachable');
  assert.strictEqual(s.find((x) => x.chain === 'eth').error, null);
  await watcher.runOnce();
  assert.strictEqual(watcher.status().find((x) => x.chain === 'btc').error, null);
  // No price from either source: nothing to credit with
  chain.priceDown = true;
  assert.deepStrictEqual(await provider.rates(), {});
  chain.priceDown = false;
});
