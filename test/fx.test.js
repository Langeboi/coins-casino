const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-fx-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const fxLib = require('../src/fx');

let server, base, fetches = 0, fail = false;
const fakeRates = async () => { fetches++; if (fail) throw new Error('down'); return Object.fromEntries(fxLib.FIAT_CODES.map((c) => [c, c === 'EUR' ? 0.9 : c === 'DKK' ? 7 : 2])); };
test.before(async () => {
  server = createApp({ db: openDb(path.join(tmp, 't.db')), payments: new MockPaymentProvider(), fx: fxLib.createFx({ fetchRates: fakeRates }) }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body } = {}) => {
    const res = await fetch(base + p, { method, headers: { cookie, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}

test('currency defaults from country, can be changed, and is remembered', async () => {
  const c = client();
  const s = await c('/api/signup', { method: 'POST', body: { firstName: 'Ann', lastName: 'Fx', email: 'fx@test.dk', password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true } });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));
  assert.strictEqual((await c('/api/me')).data.displayCurrency, 'DKK');
  assert.strictEqual((await c('/api/profile/currency', { method: 'POST', body: { currency: 'eur' } })).data.displayCurrency, 'EUR');
  assert.strictEqual((await c('/api/me')).data.displayCurrency, 'EUR');
  assert.strictEqual((await c('/api/profile/currency', { method: 'POST', body: { currency: 'XYZ' } })).status, 400);
  assert.strictEqual((await c('/api/me')).data.displayCurrency, 'EUR');
});

test('rates are cached and fall back when the API is down', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { firstName: 'Bo', lastName: 'Fx', email: 'fx2@test.dk', password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Oslo', postalCode: '0150', country: 'NO', acceptTerms: true } });
  const t = (await c('/api/fx')).data;
  assert.ok(t.currencies.length >= 30);
  assert.strictEqual(t.live, true);
  assert.strictEqual(t.currencies.find((x) => x.code === 'EUR').perUsd, 0.9);
  const n = fetches;
  await c('/api/fx');
  assert.strictEqual(fetches, n, 'served from cache');

  fail = true;
  const fx = fxLib.createFx({ fetchRates: fakeRates });
  const off = await fx.table();
  assert.strictEqual(off.live, false);
  assert.ok(off.currencies.every((x) => x.perUsd > 0), 'fallback rates for every currency');
  assert.strictEqual((await fetch(`${base}/api/fx`)).status, 401, 'needs login');
});

test('defaultFor maps countries', () => {
  assert.strictEqual(fxLib.defaultFor('de'), 'EUR');
  assert.strictEqual(fxLib.defaultFor('SE'), 'SEK');
  assert.strictEqual(fxLib.defaultFor('ZZ'), 'USD');
});
