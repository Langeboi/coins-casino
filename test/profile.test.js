const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-profile-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const limits = require('../src/limits');

let server, base, db;
test.before(async () => {
  db = openDb(path.join(tmp, 't.db'));
  server = createApp({ db, payments: new MockPaymentProvider() }).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body, form } = {}) => {
    const headers = { cookie };
    let payload;
    if (form) payload = form; else if (body !== undefined) { payload = JSON.stringify(body); headers['content-type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const ct = res.headers.get('content-type') || '';
    return { status: res.status, headers: res.headers, data: ct.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
  };
}
const person = (email) => ({ firstName: 'Bo', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Aarhus', postalCode: '8000', country: 'DK', acceptTerms: true });
const deposit = async (c, coinsAmt) => {
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: coinsAmt } });
  if (d.status !== 200) return d;
  return c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
};

test('avatar presets and uploads', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('av@x.dk') });
  assert.deepStrictEqual((await c('/api/me')).data.avatar, { type: 'preset', preset: 'coin' });
  assert.strictEqual((await c('/api/profile/avatar/preset', { method: 'POST', body: { preset: 'nope' } })).status, 400);
  assert.strictEqual((await c('/api/profile/avatar/preset', { method: 'POST', body: { preset: 'rocket' } })).data.preset, 'rocket');

  const up = (buf) => { const f = new FormData(); f.append('file', new Blob([buf], { type: 'image/png' }), 'a.png'); return c('/api/profile/avatar', { method: 'POST', form: f }); };
  assert.strictEqual((await up(Buffer.from('<svg onload=alert(1)>'))).status, 400);
  assert.strictEqual((await up(Buffer.alloc(300 * 1024, 0xff))).status, 400);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
  const r = await up(png);
  assert.strictEqual(r.data.type, 'image');
  const img = await c('/api/profile/avatar');
  assert.strictEqual(img.headers.get('content-type'), 'image/png');
  assert.ok(img.data.equals(png));
  // Other users can't read it without logging in
  assert.strictEqual((await fetch(base + '/api/profile/avatar')).status, 401);
});

test('stats add up', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('st@x.dk'), welcomeBonus: false } });
  let s = (await c('/api/profile/stats')).data;
  assert.strictEqual(s.bets, 0);
  assert.strictEqual(s.biggestWin, null);
  await deposit(c, 1200);
  for (let i = 0; i < 6; i++) await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 2 } });
  await c('/api/games/baccarat', { method: 'POST', body: { side: 'banker', amount: 1 } });
  s = (await c('/api/profile/stats')).data;
  assert.strictEqual(s.bets, 7);
  assert.strictEqual(s.wagered, 1300);
  assert.strictEqual(s.deposits.total, 120000);
  assert.strictEqual(s.favoriteGame, 'dice');
  const me = (await c('/api/me')).data;
  assert.strictEqual(120000 + s.net, me.balance);
  assert.strictEqual(s.games.reduce((a, g) => a + g.bets, 0), 7);
});

test('password change logs out other devices', async () => {
  const a = client(); const b = client();
  await a('/api/signup', { method: 'POST', body: person('pw@x.dk') });
  await b('/api/login', { method: 'POST', body: { email: 'pw@x.dk', password: 'longpassword' } });
  assert.strictEqual((await a('/api/profile/security')).data.activeSessions, 2);
  assert.strictEqual((await a('/api/profile/password', { method: 'POST', body: { currentPassword: 'wrong', newPassword: 'newpassword1' } })).status, 400);
  assert.strictEqual((await a('/api/profile/password', { method: 'POST', body: { currentPassword: 'longpassword', newPassword: 'short' } })).status, 400);
  assert.strictEqual((await a('/api/profile/password', { method: 'POST', body: { currentPassword: 'longpassword', newPassword: 'newpassword1' } })).status, 200);
  assert.strictEqual((await b('/api/me')).status, 401);
  assert.strictEqual((await a('/api/me')).status, 200);
  assert.strictEqual((await client()('/api/login', { method: 'POST', body: { email: 'pw@x.dk', password: 'newpassword1' } })).status, 200);
  assert.strictEqual((await a('/api/profile/details', { method: 'POST', body: { phone: 'call me' } })).status, 400);
  await a('/api/profile/details', { method: 'POST', body: { phone: '+45 12 34 56 78' } });
  assert.strictEqual((await a('/api/me')).data.phone, '+45 12 34 56 78');
});

test('deposit limits: lower now, raise later', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('lim@x.dk'), welcomeBonus: false } });
  const me = (await c('/api/me')).data;
  assert.strictEqual((await c('/api/limits/deposit', { method: 'POST', body: { period: 'year', limit: 10 } })).status, 400);
  assert.ok((await c('/api/limits/deposit', { method: 'POST', body: { period: 'day', limit: 1200 } })).data.applied);
  assert.strictEqual((await deposit(c, 960)).status, 200);
  const over = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 360 } });
  assert.strictEqual(over.status, 403);
  assert.match(over.data.error, /240\.00 more/);
  assert.strictEqual((await deposit(c, 240)).status, 200);

  // Raising waits 24h; lowering is immediate and clears the pending raise
  const raise = (await c('/api/limits/deposit', { method: 'POST', body: { period: 'day', limit: 6000 } })).data;
  assert.strictEqual(raise.applied, false);
  let day = (await c('/api/limits')).data.depositLimits.find((l) => l.period === 'day');
  assert.strictEqual(day.limit, 120000);
  assert.strictEqual(day.pending.limit, 600000);
  assert.strictEqual((await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 120 } })).status, 403);
  // Time passes: pending raise applies
  const later = Date.now() + 25 * 3600 * 1000;
  assert.strictEqual(limits.depositLimits(db, me.id, later).find((l) => l.period === 'day').limit, 600000);
  // Removing also waits
  assert.strictEqual((await c('/api/limits/deposit', { method: 'POST', body: { period: 'week', limit: 12000 } })).data.applied, true);
  assert.strictEqual((await c('/api/limits/deposit', { method: 'POST', body: { period: 'week', limit: null } })).data.applied, false);
  await c('/api/limits/deposit/cancel', { method: 'POST', body: { period: 'week' } });
  day = (await c('/api/limits')).data.depositLimits.find((l) => l.period === 'week');
  assert.strictEqual(day.limit, 1200000);
  assert.strictEqual(day.pending, null);
});

test('take a break blocks bets and deposits, not withdrawals', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('brk@x.dk'), welcomeBonus: false } });
  await deposit(c, 600);
  assert.strictEqual((await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'break', length: '24h' } })).status, 400); // needs confirm
  assert.strictEqual((await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'break', length: '2h', confirm: true } })).status, 400);
  const ex = await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'break', length: '7d', confirm: true } });
  assert.strictEqual(ex.data.kind, 'break');
  assert.strictEqual((await c('/api/games/roulette/bet', { method: 'POST', body: { color: 'red', amount: 1 } })).status, 403);
  assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 1 } })).status, 403);
  assert.strictEqual((await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 240 } })).status, 403);
  // Can't shorten it
  assert.strictEqual((await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'break', length: '24h', confirm: true } })).status, 400);
  // Can extend to self-exclusion
  assert.strictEqual((await c('/api/limits/exclusion', { method: 'POST', body: { kind: 'self_exclusion', length: '6m', confirm: true } })).data.kind, 'self_exclusion');
  assert.strictEqual((await c('/api/me')).data.exclusion.kind, 'self_exclusion');
  // Withdrawal isn't blocked by the exclusion (it fails on KYC instead)
  const w = await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 240, address: 'bc1qexampleaddress0000000000000000000' } });
  assert.match(w.data.error, /KYC/);
});

test('deposit bonuses: 100% / 50% / 75% on deposits 1-3, opt in/out while any are left', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('wb@x.dk'), welcomeBonus: false } });
  assert.strictEqual((await c('/api/bonus')).data.welcome, 'opted_out');
  assert.deepStrictEqual((await c('/api/bonus')).data.offers.map((o) => o.matchPercent), [100, 50, 75]);
  assert.strictEqual((await c('/api/bonus/welcome', { method: 'POST', body: { optIn: true } })).data.welcome, 'eligible');
  const r = await deposit(c, 480);
  assert.deepStrictEqual([r.data.bonus.amount, r.data.bonus.wagerRequired], [48000, 48000 * 45]);
  let b = (await c('/api/bonus')).data;
  assert.deepStrictEqual([b.welcome, b.next.deposit, b.next.matchPercent], ['eligible', 2, 50]);
  // 2nd deposit while the first bonus is still active: both run, wagering adds up
  const r2 = await deposit(c, 480);
  assert.strictEqual(r2.data.bonus.amount, 24000);
  b = (await c('/api/bonus')).data;
  assert.deepStrictEqual([b.active.bonuses.length, b.active.amount, b.active.wagerRequired], [2, 72000, 72000 * 45]);
  // 3rd deposit: 75%, capped at the max bonus
  const r3 = await deposit(c, 2400);
  assert.strictEqual(r3.data.bonus.amount, 120000);
  b = (await c('/api/bonus')).data;
  assert.deepStrictEqual([b.welcome, b.next], ['claimed', null]);
  assert.strictEqual((await c('/api/bonus/welcome', { method: 'POST', body: { optIn: false } })).status, 400);
  // A 4th deposit gets nothing; forfeiting removes all three at once
  assert.strictEqual((await deposit(c, 480)).data.bonus, null);
  const f = await c('/api/bonus/forfeit', { method: 'POST' });
  assert.deepStrictEqual([f.data.removed, f.data.forfeited], [192000, 3]);
  assert.strictEqual((await c('/api/bonus')).data.active, null);
});
