// Slots / live games: catalog, the "not connected" state, launch through the aggregator and the seamless wallet.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-games-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const { CATALOG } = require('../src/casino/catalog');
const { toMoney, toCents } = require('../src/casino');

let server, base, db, launched;
const SECRET = 'test-secret';
const fakeAggregator = async (url, opts) => {
  if (url.endsWith('/sessions')) {
    assert.strictEqual(opts.headers['x-signature'], crypto.createHmac('sha256', SECRET).update(opts.body).digest('hex'));
    launched = JSON.parse(opts.body);
    return new Response(JSON.stringify({ url: `https://games.example/launch?t=${launched.session_token}` }), { status: 200 });
  }
  return new Response(JSON.stringify({ games: [{ id: 'vs20olympgate', name: 'Gates of Olympus', provider: 'Pragmatic Play', type: 'slot', thumbnail: 'https://cdn.example/g.png' }, { id: 'live-mw', name: 'Mega Wheel', type: 'live', category: 'wheel' }] }), { status: 200 });
};

test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  server = createApp({ db, payments: new MockPaymentProvider(), casinoFetch: fakeAggregator }).listen(0);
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
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
}
const person = (email) => ({ firstName: 'Ann', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });
const walletCall = (body, secret = SECRET) => {
  const raw = JSON.stringify(body);
  return fetch(base + '/api/webhooks/casino', { method: 'POST', headers: { 'content-type': 'application/json', 'x-signature': crypto.createHmac('sha256', secret).update(raw).digest('hex') }, body: raw })
    .then(async (r) => ({ status: r.status, data: await r.json() }));
};

test('built-in catalog: Pragmatic slots and live games with unique ids', () => {
  assert.ok(CATALOG.filter((g) => g.kind === 'slot').length > 300);
  assert.ok(CATALOG.filter((g) => g.kind === 'live').length > 30);
  assert.strictEqual(new Set(CATALOG.map((g) => g.id)).size, CATALOG.length);
  assert.strictEqual(CATALOG.find((g) => g.name === 'Gates of Olympus').theme, 'olympus');
  assert.ok(CATALOG.find((g) => g.name === 'The Dog House Megaways').tags.includes('megaways'));
});

test('money conversion rounds the balance down for the aggregator', () => {
  assert.strictEqual(toMoney(1200), '1.00'); // 12 Coins = 1 USD at the default rate
  assert.strictEqual(toMoney(1199), '0.99');
  assert.strictEqual(toCents('2.50'), 2.5 * 100 * config.COINS_PER_USD);
  assert.throws(() => toCents('-1'));
});

test('not connected: catalog shows, launch explains, wallet refuses', async () => {
  const cat = await fetch(base + '/api/casino/games').then((r) => r.json());
  assert.strictEqual(cat.connected, false);
  assert.strictEqual(cat.source, 'builtin');
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('nc@x.dk') });
  const l = await c('/api/casino/launch', { method: 'POST', body: { gameId: 'pp-gates-of-olympus' } });
  assert.strictEqual(l.status, 409);
  assert.strictEqual((await walletCall({ action: 'balance', session_token: 'x' })).status, 404);
});

test('connected: launch, bet, win, retries, rollback and forged calls', async () => {
  Object.assign(config.casino, { aggregator: 'TestAgg', apiUrl: 'https://agg.example', operatorId: 'op1', secret: SECRET });
  const c = client();
  const s = await c('/api/signup', { method: 'POST', body: person('slots@x.dk') });
  const uid = s.data.user?.id ?? db.prepare('SELECT id FROM users WHERE email = ?').get('slots@x.dk').id;
  tx(db, () => ledger.post(db, uid, 'admin_adjustment', 120_00, 'test')); // 120 Coins = 10 USD

  assert.strictEqual((await c('/api/casino/launch', { method: 'POST', body: { gameId: 'nope' } })).status, 404);
  const l = await c('/api/casino/launch', { method: 'POST', body: { gameId: 'pp-gates-of-olympus', kind: 'slot' } });
  assert.strictEqual(l.status, 200, JSON.stringify(l.data));
  assert.match(l.data.url, /^https:\/\/games\.example/);
  assert.strictEqual(launched.player_id, String(uid));
  const token = launched.session_token;

  assert.deepStrictEqual((await walletCall({ action: 'balance', session_token: token })).data, { balance: '10.00', currency: 'USD' });
  assert.strictEqual((await walletCall({ action: 'balance', session_token: token }, 'wrong')).status, 401);

  const bet = { action: 'bet', session_token: token, transaction_id: 't1', round_id: 'r1', game_id: 'pp-gates-of-olympus', amount: '2.00' };
  assert.strictEqual((await walletCall(bet)).data.balance, '8.00');
  assert.strictEqual((await walletCall(bet)).data.balance, '8.00'); // retry: charged once
  assert.strictEqual(ledger.balance(db, uid), 96_00);
  assert.strictEqual((await walletCall({ ...bet, transaction_id: 't-big', amount: '50.00' })).data.error, 'INSUFFICIENT_FUNDS');

  const win = { action: 'win', session_token: token, transaction_id: 't2', round_id: 'r1', game_id: 'pp-gates-of-olympus', amount: '5.00' };
  assert.strictEqual((await walletCall(win)).data.balance, '13.00');
  assert.strictEqual((await walletCall(win)).data.balance, '13.00');

  await walletCall({ ...bet, transaction_id: 't3', round_id: 'r2' });
  const rb = { action: 'rollback', session_token: token, transaction_id: 't4', reference_transaction_id: 't3', round_id: 'r2', game_id: 'pp-gates-of-olympus' };
  assert.strictEqual((await walletCall(rb)).data.balance, '13.00');
  assert.strictEqual((await walletCall({ ...rb, transaction_id: 't5' })).data.balance, '13.00'); // second rollback of the same bet: no refund
  // A rollback that arrives before its bet blocks the late bet.
  await walletCall({ ...rb, transaction_id: 't6', reference_transaction_id: 't7' });
  assert.strictEqual((await walletCall({ ...bet, transaction_id: 't7' })).data.balance, '13.00');
  assert.ok(ledger.audit(db).ok);

  // Admin sync replaces the built-in list with the aggregator's (official thumbnails).
  const app = require('../src/casino').createCasino(db, { fetchImpl: fakeAggregator });
  assert.deepStrictEqual(await app.sync(), { games: 2 });
  const cat = await fetch(base + '/api/casino/games').then((r) => r.json());
  assert.strictEqual(cat.source, 'aggregator');
  assert.strictEqual(cat.games[0].thumbnail, 'https://cdn.example/g.png');
  assert.strictEqual(cat.games[1].kind, 'live');
});
