// Forgot password by email, one-time links, and blocked countries.
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-pwr-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');

const sent = [];
const mailer = { send: async (m) => { sent.push(m); return { sent: true }; } };
let server, base, db;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  server = createApp({ db, payments: new MockPaymentProvider('pwr'), mailer }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function client(headersExtra = {}) {
  let cookie = '';
  return async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie, ...headersExtra };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}
const signup = (c, email, extra = {}) => c('/api/signup', { method: 'POST', body: { firstName: 'Ida', lastName: 'Test', email, password: 'oldpassword1', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Odense', postalCode: '5000', country: 'DK', acceptTerms: true, ...extra } });
const tokenFrom = (m) => /token=([0-9a-f]{64})/.exec(m.text)[1];
const waitMail = async (n) => { for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 10)); };

test('forgot password: same answer for unknown emails, one-time link, signs out everywhere', async () => {
  const c = client();
  assert.strictEqual((await signup(c, 'ida@x.dk')).status, 200);
  assert.strictEqual((await c('/api/me')).status, 200);

  const unknown = await client()('/api/password/forgot', { method: 'POST', body: { email: 'nobody@x.dk' } });
  const known = await client()('/api/password/forgot', { method: 'POST', body: { email: 'IDA@x.dk' } });
  assert.deepStrictEqual([unknown.status, known.status], [200, 200]);
  assert.strictEqual(unknown.data.message, known.data.message);
  await waitMail(1);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, 'ida@x.dk');
  const token = tokenFrom(sent[0]);
  // Only a hash is stored.
  assert.ok(!db.prepare('SELECT 1 FROM password_resets WHERE token_hash = ?').get(token));

  const r = client();
  assert.strictEqual((await r('/api/password/reset', { method: 'POST', body: { token, password: 'short' } })).status, 400);
  // Two tabs at once: only one wins.
  const both = await Promise.all([r('/api/password/reset', { method: 'POST', body: { token, password: 'brandnewpass1' } }), r('/api/password/reset', { method: 'POST', body: { token, password: 'otherpassword2' } })]);
  assert.deepStrictEqual(both.map((x) => x.status).sort(), [200, 400]);
  assert.strictEqual((await c('/api/me')).status, 401); // old session is gone
  const which = both[0].status === 200 ? 'brandnewpass1' : 'otherpassword2';
  assert.strictEqual((await client()('/api/login', { method: 'POST', body: { email: 'ida@x.dk', password: 'oldpassword1' } })).status, 401);
  assert.strictEqual((await client()('/api/login', { method: 'POST', body: { email: 'ida@x.dk', password: which } })).status, 200);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'password_reset'").get());
});

test('reset links expire, and only the newest one works', async () => {
  const c = client();
  await signup(c, 'exp@x.dk');
  const before = sent.length;
  await client()('/api/password/forgot', { method: 'POST', body: { email: 'exp@x.dk' } });
  await waitMail(before + 1);
  await client()('/api/password/forgot', { method: 'POST', body: { email: 'exp@x.dk' } });
  await waitMail(before + 2);
  const [first, second] = sent.slice(before).map(tokenFrom);
  assert.strictEqual((await client()('/api/password/reset', { method: 'POST', body: { token: first, password: 'brandnewpass1' } })).status, 400);
  db.prepare('UPDATE password_resets SET expires_at = 0').run();
  assert.strictEqual((await client()('/api/password/reset', { method: 'POST', body: { token: second, password: 'brandnewpass1' } })).status, 400);
});

test('blocked countries: refused at signup, and by IP country when the proxy sends it', async () => {
  assert.ok(config.blockedCountries.includes('US'));
  const r = await signup(client(), 'us@x.dk', { country: 'US' });
  assert.strictEqual(r.status, 451);
  assert.match(r.data.error, /country/);
  config.geoCountryHeader = 'cf-ipcountry';
  try {
    const fromUs = client({ 'cf-ipcountry': 'US' });
    assert.strictEqual((await signup(fromUs, 'dk-in-us@x.dk')).status, 451);
    const c = client();
    await signup(c, 'traveller@x.dk');
    assert.strictEqual((await client({ 'cf-ipcountry': 'FR' })('/api/login', { method: 'POST', body: { email: 'traveller@x.dk', password: 'oldpassword1' } })).status, 451);
    assert.strictEqual((await client({ 'cf-ipcountry': 'DK' })('/api/login', { method: 'POST', body: { email: 'traveller@x.dk', password: 'oldpassword1' } })).status, 200);
  } finally { config.geoCountryHeader = ''; }
});
