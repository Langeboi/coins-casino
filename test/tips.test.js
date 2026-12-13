process.env.CHAT = '1'; // chat (and chat rain) are off by default
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-tips-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const security = require('../src/security');

let server, base, db, app;
test.before(async () => {
  config.chat.cooldownMs = 0;
  config.tips.cooldownMs = 0; // the cooldown has its own test
  db = openDb(path.join(tmp, 't.db'));
  app = createApp({ db, payments: new MockPaymentProvider() });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => security.reset()); // many signups from one IP
test.after(() => { server.close(); app.locals.roulette.stop?.(); app.locals.crash.stop?.(); });

function client() {
  let cookie = '';
  return async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}
let n = 0;
// A signed-up player. ready = KYC approved, enough wagered to tip, and `coins` in the balance (no bonus).
async function player(firstName, { ready = true, coins = 0, lastName = 'Test' } = {}) {
  const c = client();
  const email = `tip${++n}@x.dk`;
  const s = await c('/api/signup', { method: 'POST', body: { firstName, lastName, email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true } });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));
  const id = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  if (ready) {
    db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(id);
    db.prepare('INSERT INTO user_vip (user_id, wagered) VALUES (?, ?)').run(id, 12_000_00); // level 3+
  }
  if (coins) tx(db, () => ledger.post(db, id, 'admin_adjustment', coins * 100, 'test'));
  const msg = (await c('/api/chat', { method: 'POST', body: { text: `hi from ${firstName} ${n}` } })).data;
  return { c, id, msg };
}
const tip = (p, body) => p.c('/api/tips', { method: 'POST', body });
const bal = (id) => ledger.balance(db, id);

test('tip by message id and by name: Coins move, both histories show it, chat announces it', async () => {
  const a = await player('Ava', { coins: 1200 });
  const b = await player('Ben', { ready: false });
  const r = await tip(a, { messageId: b.msg.id, amount: 150 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual([r.data.amount, r.data.balance, r.data.to], [15000, 105000, 'Ben T.']);
  assert.deepStrictEqual([bal(a.id), bal(b.id)], [105000, 15000]);

  const r2 = await tip(a, { name: '@ben t.', amount: 24 });
  assert.strictEqual(r2.status, 200, JSON.stringify(r2.data));
  assert.strictEqual(bal(b.id), 17400);

  const ha = (await a.c('/api/wallet')).data.transactions;
  const hb = (await b.c('/api/wallet')).data.transactions;
  assert.deepStrictEqual([ha[0].type, ha[0].amount, ha[0].counterpart], ['tip_sent', -2400, 'Ben T.']);
  assert.deepStrictEqual([hb[0].type, hb[0].amount, hb[0].counterpart], ['tip_received', 2400, 'Ava T.']);
  const chat = (await b.c('/api/chat')).data.messages;
  assert.ok(chat.some((m) => m.kind === 'system' && m.text === 'Ava T. tipped Ben T. 150.00 Coins'));
  assert.ok(ledger.audit(db).ok);
});

test('sender rules: KYC, level, bonus funds, balance, self, amount limits', async () => {
  const target = await player('Cal', { ready: false });
  const fresh = await player('Dee', { ready: false, coins: 1200 });
  let r = await tip(fresh, { messageId: target.msg.id, amount: 60 });
  assert.strictEqual(r.status, 403); assert.match(r.data.error, /KYC/);
  db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(fresh.id);
  r = await tip(fresh, { messageId: target.msg.id, amount: 60 });
  assert.strictEqual(r.status, 403); assert.match(r.data.error, /level 3/);

  // Active welcome bonus: nothing can be tipped until it is wagered or forfeited.
  const e = await player('Eli');
  const d = await e.c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 600 } });
  await e.c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  assert.strictEqual(bal(e.id), 120000); // 600 + 600 bonus
  r = await tip(e, { messageId: target.msg.id, amount: 60 });
  assert.strictEqual(r.status, 403); assert.match(r.data.error, /Bonus/);
  await e.c('/api/bonus/forfeit', { method: 'POST' });
  r = await tip(e, { messageId: target.msg.id, amount: 60 });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));

  r = await tip(e, { messageId: target.msg.id, amount: 12000 });
  assert.match(r.data.error, /Insufficient/);
  r = await tip(e, { messageId: e.msg.id, amount: 60 });
  assert.match(r.data.error, /yourself/);
  r = await tip(e, { messageId: target.msg.id, amount: 6 });
  assert.match(r.data.error, /smallest/);
  r = await tip(e, { messageId: target.msg.id, amount: 'abc' });
  assert.match(r.data.error, /smallest/);
  r = await tip(e, { messageId: target.msg.id, amount: config.tips.maxCoins / 100 + 1 });
  assert.match(r.data.error, /largest/);
  assert.ok(ledger.audit(db).ok);
});

test('daily cap, cooldown and hourly count', async () => {
  const rich = await player('Fay', { coins: 240_000 });
  const t = await player('Gus', { ready: false });
  for (let i = 0; i < 5; i++) assert.strictEqual((await tip(rich, { messageId: t.msg.id, amount: 12000 })).status, 200);
  const r = await tip(rich, { messageId: t.msg.id, amount: 12 });
  assert.match(r.data.error, /60,000.00 Coins a day. 0.00 left/);

  const s = await player('Hal', { coins: 1200 });
  config.tips.cooldownMs = 10_000;
  assert.strictEqual((await tip(s, { messageId: t.msg.id, amount: 12 })).status, 200);
  assert.strictEqual((await tip(s, { messageId: t.msg.id, amount: 12 })).status, 429);
  config.tips.cooldownMs = 0;
  const old = config.tips.perHour;
  config.tips.perHour = 3;
  await tip(s, { messageId: t.msg.id, amount: 12 });
  await tip(s, { messageId: t.msg.id, amount: 12 });
  const last = await tip(s, { messageId: t.msg.id, amount: 12 });
  assert.strictEqual(last.status, 429); assert.match(last.data.error, /this hour/);
  config.tips.perHour = old;
});

test('names must be unique among recent chatters; muted and excluded players are blocked', async () => {
  const s = await player('Ivy', { coins: 1200 });
  await player('Jo', { ready: false, lastName: 'Same' });
  const j2 = await player('Jo', { ready: false, lastName: 'Same' });
  let r = await tip(s, { name: 'Jo S.', amount: 12 });
  assert.strictEqual(r.status, 409); assert.match(r.data.error, /More than one/);
  r = await tip(s, { name: 'Nobody Here', amount: 12 });
  assert.strictEqual(r.status, 404);
  assert.strictEqual((await tip(s, { messageId: j2.msg.id, amount: 12 })).status, 200); // the button still works

  db.prepare('INSERT INTO exclusions (user_id, kind, until) VALUES (?, ?, ?)').run(j2.id, 'break', Date.now() + 3_600_000);
  r = await tip(s, { messageId: j2.msg.id, amount: 12 });
  assert.match(r.data.error, /can't receive/);

  app.locals.chat.mute(s.id, 60, 'spam', 1);
  r = await tip(s, { messageId: j2.msg.id, amount: 12 });
  assert.match(r.data.error, /muted/);
  app.locals.chat.mute(s.id, 0, null, 1);

  const anon = client();
  assert.strictEqual((await anon('/api/tips', { method: 'POST', body: { name: 'Ivy T.', amount: 12 } })).status, 401);
});

test('a received tip has to be wagered 3x like a deposit, so tipping a second account cannot dodge the early-withdrawal fee', async () => {
  const turnover = require('../src/turnover');
  const a = await player('Gus', { coins: 1200 });
  const b = await player('Hal');
  assert.strictEqual(turnover.status(db, b.id).unwagered, 0);
  const t = await tip(a, { messageId: b.msg.id, amount: 480 });
  assert.strictEqual(t.status, 200, JSON.stringify(t.data));
  const s = turnover.status(db, b.id);
  assert.strictEqual(s.remaining, 1_440_00);
  assert.strictEqual(s.unwagered, 480_00);
  assert.strictEqual(turnover.quote(db, b.id, 480_00).fee, 72_00);
});
