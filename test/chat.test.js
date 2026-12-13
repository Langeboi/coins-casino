process.env.CHAT = '1'; // chat (and chat rain) are off by default
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-chat-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const { clean } = require('../src/chat');

let server, base, db, app;
test.before(async () => {
  config.chat.cooldownMs = 0; // tests post back to back; the cooldown has its own test below
  db = openDb(path.join(tmp, 't.db'));
  app = createApp({ db, payments: new MockPaymentProvider() });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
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
const person = (email, firstName = 'Ann') => ({ firstName, lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });

test('clean(): strips invisible characters, collapses spaces, blocks links and over-long messages', () => {
  assert.strictEqual(clean('  hi​‮   there\n\n '), 'hi there');
  assert.throws(() => clean('   '), /Type a message/);
  assert.throws(() => clean('x'.repeat(config.chat.maxLength + 1)), /at most/);
  assert.throws(() => clean('free coins at https://evil.example'), /Links/);
  assert.throws(() => clean('go to scam.gg now'), /Links/);
  assert.strictEqual(clean('gg wp 2.5x'), 'gg wp 2.5x');
});

test('players chat; markup stays text; anonymous can read but not post', async () => {
  const anon = client();
  assert.strictEqual((await anon('/api/chat', { method: 'POST', body: { text: 'hi' } })).status, 401);
  const c = client();
  assert.strictEqual((await c('/api/signup', { method: 'POST', body: person('chat1@x.dk') })).status, 200);
  const xss = '<img src=x onerror=alert(1)>';
  const p = await c('/api/chat', { method: 'POST', body: { text: xss } });
  assert.strictEqual(p.status, 200, JSON.stringify(p.data));
  assert.strictEqual(p.data.text, xss); // stored and returned as plain text; the browser renders it with textContent
  assert.strictEqual(p.data.name, 'Ann T.');
  const st = (await anon('/api/chat')).data;
  assert.ok(st.messages.some((m) => m.text === xss && m.kind === 'user'));
  assert.ok(st.messages.every((m) => m.userId === undefined)); // user ids only go to staff
  // Same text again right away is refused.
  assert.strictEqual((await c('/api/chat', { method: 'POST', body: { text: xss } })).status, 429);
});

test('long-poll answers as soon as a message arrives', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('chat2@x.dk', 'Bo') });
  const { version } = (await c('/api/chat')).data;
  const t0 = Date.now();
  const waiting = c(`/api/chat?v=${version}`);
  setTimeout(() => app.locals.chat.postAs({ name: 'Lucky Lars', text: 'who is on crash?' }), 100);
  const st = (await waiting).data;
  assert.ok(Date.now() - t0 < 5000);
  const bot = st.messages.at(-1);
  assert.deepStrictEqual([bot.kind, bot.name, bot.text], ['bot', 'Lucky Lars', 'who is on crash?']);
});

test('bot hook: postAs cleans text and onMessage sees every message', () => {
  const chat = app.locals.chat;
  const seen = [];
  const off = chat.onMessage((m) => seen.push(m));
  chat.postAs({ kind: 'system', name: 'Coins', text: 'Jackpot hit!' });
  off();
  chat.postAs({ name: 'Bot', text: 'not seen' });
  assert.deepStrictEqual(seen.map((m) => m.text), ['Jackpot hit!']);
  assert.throws(() => chat.postAs({ kind: 'user', name: 'x', text: 'y' }));
  assert.throws(() => chat.postAs({ name: 'Bot', text: 'visit www.scam.example' }), /Links/);
});

test('rate limits: cooldown and per-minute cap', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('chat3@x.dk', 'Cy') });
  config.chat.cooldownMs = 10_000;
  assert.strictEqual((await c('/api/chat', { method: 'POST', body: { text: 'one' } })).status, 200);
  assert.strictEqual((await c('/api/chat', { method: 'POST', body: { text: 'two' } })).status, 429);
  config.chat.cooldownMs = 0;
  let last;
  for (let i = 0; i < config.chat.perMinute + 1; i++) last = await c('/api/chat', { method: 'POST', body: { text: `msg ${i}` } });
  assert.strictEqual(last.status, 429);
});

test('admins can delete messages and mute players', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('chat4@x.dk', 'Di') });
  const m = (await c('/api/chat', { method: 'POST', body: { text: 'rude' } })).data;
  const userId = db.prepare("SELECT id FROM users WHERE email = 'chat4@x.dk'").get().id;
  // Players can't use the admin routes.
  assert.strictEqual((await c(`/api/admin/chat/${m.id}/delete`, { method: 'POST' })).status, 403);
  app.locals.chat.remove(m.id, 1);
  assert.ok(!(await c('/api/chat')).data.messages.some((x) => x.id === m.id));
  app.locals.chat.mute(userId, 60, 'spam', 1);
  const r = await c('/api/chat', { method: 'POST', body: { text: 'still here' } });
  assert.strictEqual(r.status, 403);
  assert.match(r.data.error, /muted/);
  app.locals.chat.mute(userId, 0, null, 1);
  assert.strictEqual((await c('/api/chat', { method: 'POST', body: { text: 'sorry' } })).status, 200);
});
