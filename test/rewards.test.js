// Promotions: chat rain, wager races, promo codes, reloads, the daily case, achievements and their admin controls.
process.env.CHAT = '1'; // chat (and chat rain) are off by default
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-rewards-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const { openDb, tx } = require('../src/db');
const ledger = require('../src/ledger');
const turnover = require('../src/turnover');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const security = require('../src/security');

let server, base, db, app;
test.before(async () => {
  config.chat.cooldownMs = 0;
  config.rewards.ipGuard = false; // every test player comes from 127.0.0.1; the guard has its own test
  db = openDb(path.join(tmp, 't.db'));
  app = createApp({ db, payments: new MockPaymentProvider() });
  app.locals.rain.stop(); // tests drive the rain with tick()
  app.locals.races.stop();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.beforeEach(() => security.reset());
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
const sqlNow = (ms = Date.now()) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
// A player with: KYC (optional), lifetime wagering for their level, recent bets, a deposit, a chat message, and Coins.
async function player(firstName, { kyc = true, level = 5, recentWager = 600, coins = 0, deposit = true, chat = true } = {}) {
  const c = client();
  const email = `rw${++n}@x.dk`;
  const s = await c('/api/signup', { method: 'POST', body: { firstName, lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true, welcomeBonus: false } });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));
  const id = db.prepare('SELECT id FROM users WHERE email = ?').get(email).id;
  db.prepare('UPDATE users SET wants_welcome_bonus = 0 WHERE id = ?').run(id);
  if (kyc) db.prepare("UPDATE users SET kyc_status = 'approved' WHERE id = ?").run(id);
  db.prepare('INSERT INTO user_vip (user_id, wagered) VALUES (?, ?)').run(id, config.vip.levelBase * level * level);
  if (recentWager) addBet(id, 'dice', recentWager * 100);
  if (deposit) db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status) VALUES (?, 'BTC', 100, 100, 'credited')").run(id);
  if (coins) tx(db, () => ledger.post(db, id, 'admin_adjustment', coins * 100, 'test'));
  if (chat) assert.strictEqual((await c('/api/chat', { method: 'POST', body: { text: `hello ${firstName} ${n}` } })).status, 200);
  return { c, id };
}
function addBet(userId, game, amount, payout = 0, at = sqlNow()) {
  const seed = db.prepare('SELECT id FROM seeds WHERE user_id = ? AND active = 1').get(userId)?.id
    ?? Number(db.prepare("INSERT INTO seeds (user_id, server_seed, server_seed_hash, client_seed) VALUES (?, 'x', 'y', 'z')").run(userId).lastInsertRowid);
  db.prepare("INSERT INTO bets (user_id, game, amount, payout, seed_id, nonce, result, status, created_at) VALUES (?, ?, ?, ?, ?, 0, '{}', 'settled', ?)")
    .run(userId, game, amount, payout, seed, at);
}
const bal = (id) => ledger.balance(db, id);
async function admin() {
  const p = await player('Admin', { chat: false });
  db.prepare("UPDATE users SET is_admin = 1, totp_enabled = 1 WHERE id = ?").run(p.id);
  db.prepare('UPDATE user_sessions SET mfa_at = ? WHERE user_id = ?').run(Date.now(), p.id);
  return p;
}
const ledgerOk = () => assert.ok(ledger.audit(db).ok, 'every balance matches its ledger');

test('house rain: eligible players join, the pot is split evenly and counts as a deposit for the 3x rule', async () => {
  const rain = app.locals.rain;
  const a = await player('Rae');
  const b = await player('Ron');
  const lowLevel = await player('Lou', { level: 1 });
  const noWager = await player('Nia', { recentWager: 0 });
  const silent = await player('Sid', { chat: false });

  const start = await (await admin()).c('/api/admin/rain/start', { method: 'POST', body: { coins: 10 } });
  assert.strictEqual(start.status, 200, JSON.stringify(start.data));
  const st = await a.c('/api/rain');
  assert.strictEqual(st.data.open.pot, 1000);

  assert.strictEqual((await a.c('/api/rain/join', { method: 'POST' })).status, 200);
  assert.strictEqual((await a.c('/api/rain/join', { method: 'POST' })).status, 409, 'joining twice');
  assert.strictEqual((await b.c('/api/rain/join', { method: 'POST' })).status, 200);
  const l = await lowLevel.c('/api/rain/join', { method: 'POST' });
  assert.strictEqual(l.status, 403); assert.match(l.data.error, /level 2/);
  const w = await noWager.c('/api/rain/join', { method: 'POST' });
  assert.strictEqual(w.status, 403); assert.match(w.data.error, /Wager/);
  const s = await silent.c('/api/rain/join', { method: 'POST' });
  assert.strictEqual(s.status, 403); assert.match(s.data.error, /chat/);

  const chatState = await a.c('/api/chat');
  assert.strictEqual(chatState.data.rain.open.entries, 2);
  assert.strictEqual(chatState.data.rain.open.joined, true);

  const out = rain.tick(Date.now() + 120_000);
  assert.deepStrictEqual([out.winners, out.share], [2, 500]);
  assert.deepStrictEqual([bal(a.id), bal(b.id)], [500, 500]);
  assert.strictEqual(turnover.status(db, a.id).remaining, 1500, 'rain counts as a deposit: 3x to wager');
  assert.strictEqual(db.prepare("SELECT type FROM transactions WHERE user_id = ? ORDER BY id DESC").get(a.id).type, 'reward');
  assert.strictEqual(rain.tick(Date.now() + 130_000), null, 'paid once');
  assert.match(db.prepare("SELECT text FROM chat_messages WHERE name = 'Rain' ORDER BY id DESC").get().text, /split between 2 players/);
  ledgerOk();
});

test('player rain: Coins leave the sender, they cannot catch it, bonus money and unverified players are refused', async () => {
  const rain = app.locals.rain;
  const rich = await player('Rich', { coins: 500 });
  const catcher = await player('Cat');
  const unverified = await player('Una', { kyc: false, coins: 500 });

  const u = await unverified.c('/api/rain', { method: 'POST', body: { amount: 100 } });
  assert.strictEqual(u.status, 403); assert.match(u.data.error, /KYC/);
  const small = await rich.c('/api/rain', { method: 'POST', body: { amount: 1 } });
  assert.strictEqual(small.status, 400);

  const r = await rich.c('/api/rain', { method: 'POST', body: { amount: 100 } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.started, true);
  assert.strictEqual(bal(rich.id), 40000);
  const self = await rich.c('/api/rain/join', { method: 'POST' });
  assert.strictEqual(self.status, 403);
  assert.strictEqual((await catcher.c('/api/rain/join', { method: 'POST' })).status, 200);

  // Active bonus: can't add bonus money.
  db.prepare("INSERT INTO bonuses (user_id, kind, amount, wager_required) VALUES (?, 'promo', 100, 4500)").run(rich.id);
  const withBonus = await rich.c('/api/rain', { method: 'POST', body: { amount: 100 } });
  assert.strictEqual(withBonus.status, 403); assert.match(withBonus.data.error, /Bonus/);
  db.prepare("UPDATE bonuses SET status = 'forfeited' WHERE user_id = ?").run(rich.id);

  rain.tick(Date.now() + 120_000);
  assert.strictEqual(bal(catcher.id), 10000);
  assert.strictEqual(db.prepare("SELECT type FROM transactions WHERE user_id = ? ORDER BY id DESC").get(catcher.id).type, 'rain_received');
  assert.strictEqual(turnover.status(db, catcher.id).remaining, 30000, 'received rain counts as a deposit, like a tip');

  // Nobody joins: the player's Coins come back.
  await rich.c('/api/rain', { method: 'POST', body: { amount: 100 } });
  rain.tick(Date.now() + 120_000);
  assert.strictEqual(bal(rich.id), 40000);
  ledgerOk();
});

test('alt-account guard: two accounts from the same IP cannot both catch a rain or use a code', async () => {
  config.rewards.ipGuard = true;
  try {
    const a = await player('Alt');
    const b = await player('Bob');
    await (await admin()).c('/api/admin/rain/start', { method: 'POST', body: { coins: 5 } });
    assert.strictEqual((await a.c('/api/rain/join', { method: 'POST' })).status, 200);
    const second = await b.c('/api/rain/join', { method: 'POST' });
    assert.strictEqual(second.status, 403); assert.match(second.data.error, /Another account/);
    app.locals.rain.tick(Date.now() + 120_000);
  } finally { config.rewards.ipGuard = false; }
});

test('races: leaderboard ranks weighted wagering, settles once and pays the configured prizes', async () => {
  const races = app.locals.races;
  const yesterday = Date.now() - 86_400_000;
  const y = sqlNow(new Date(new Date(yesterday).toISOString().slice(0, 10) + 'T12:00:00Z').getTime());
  const a = await player('Ace', { recentWager: 0 });
  const b = await player('Bea', { recentWager: 0 });
  const c = await player('Cy', { recentWager: 0 });
  addBet(a.id, 'dice', 3000_00, 0, y);
  addBet(b.id, 'blackjack', 10000_00, 0, y); // counts 10% = 1,000
  addBet(c.id, 'plinko', 2000_00, 0, y);
  addBet(c.id, 'dice', 10, 0, y);
  // Pretend the feature started before yesterday.
  db.prepare("UPDATE app_meta SET value = '0' WHERE key = 'races_since'").run();
  const { createRaces } = require('../src/races');
  const fresh = createRaces(db, app.locals.chat);
  const key = `daily:${new Date(yesterday).toISOString().slice(0, 10)}`;
  const out = fresh.settle(key);
  const mine = out.winners.filter((w) => [a.id, b.id, c.id].includes(w.userId));
  assert.deepStrictEqual(mine.map((w) => w.userId), [a.id, c.id, b.id]);
  assert.strictEqual(bal(a.id), config.races.daily.prizes[out.winners.find((w) => w.userId === a.id).place - 1]);
  assert.strictEqual(fresh.settle(key), null, 'paid once');
  assert.ok(races.state(a.id).daily.previous.winners.length >= 3);
  const today = await a.c('/api/races');
  assert.strictEqual(today.status, 200);
  assert.ok(Array.isArray(today.data.weekly.leaderboard));
  ledgerOk();
});

test('promo codes: admin creates, players redeem once, limits and expiry hold, bonus mode carries 45x wagering', async () => {
  const adm = await admin();
  const bad = await adm.c('/api/admin/promos', { method: 'POST', body: { code: 'no', amount: 5 } });
  assert.strictEqual(bad.status, 400);
  const p = await adm.c('/api/admin/promos', { method: 'POST', body: { code: 'xmas', amount: 12, maxUses: 2 } });
  assert.strictEqual(p.status, 200, JSON.stringify(p.data));
  assert.deepStrictEqual([p.data.code, p.data.mode, p.data.wager_multiplier], ['XMAS', 'bonus', 45]);
  const cash = await adm.c('/api/admin/promos', { method: 'POST', body: { code: 'CASH5', amount: 5, mode: 'cash', requireDeposit: false } });
  assert.strictEqual(cash.status, 200);

  const a = await player('Pia');
  const b = await player('Per');
  const c = await player('Pam');
  const noDep = await player('Ned', { deposit: false });
  const r = await a.c('/api/promo/redeem', { method: 'POST', body: { code: ' xmas ' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  const bonusRow = db.prepare("SELECT * FROM bonuses WHERE user_id = ? AND kind = 'promo'").get(a.id);
  assert.deepStrictEqual([bonusRow.amount, bonusRow.wager_required, bonusRow.status], [1200, 54000, 'active']);
  assert.strictEqual((await a.c('/api/promo/redeem', { method: 'POST', body: { code: 'XMAS' } })).status, 409);
  const nd = await noDep.c('/api/promo/redeem', { method: 'POST', body: { code: 'XMAS' } });
  assert.strictEqual(nd.status, 403); assert.match(nd.data.error, /deposit/);
  assert.strictEqual((await b.c('/api/promo/redeem', { method: 'POST', body: { code: 'XMAS' } })).status, 200);
  const used = await c.c('/api/promo/redeem', { method: 'POST', body: { code: 'XMAS' } });
  assert.strictEqual(used.status, 410); assert.match(used.data.error, /used up/);
  assert.strictEqual((await c.c('/api/promo/redeem', { method: 'POST', body: { code: 'nope' } })).status, 404);

  const cr = await noDep.c('/api/promo/redeem', { method: 'POST', body: { code: 'cash5' } });
  assert.strictEqual(cr.status, 200);
  assert.strictEqual(turnover.status(db, noDep.id).remaining, 1500);

  await adm.c(`/api/admin/promos/${cash.data.id}/active`, { method: 'POST', body: { active: false } });
  assert.strictEqual((await c.c('/api/promo/redeem', { method: 'POST', body: { code: 'cash5' } })).status, 404);
  db.prepare("UPDATE promo_codes SET expires_at = ?, active = 1 WHERE id = ?").run(Date.now() - 1000, cash.data.id);
  assert.strictEqual((await c.c('/api/promo/redeem', { method: 'POST', body: { code: 'cash5' } })).status, 410);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'promo_created'").get());
  ledgerOk();
});

test('reloads: amount by level, capped by recent house edge, once per day and week', async () => {
  const p = await player('Rex', { level: 10, recentWager: 1000 });
  const st = (await p.c('/api/rewards')).data;
  assert.strictEqual(st.reload.daily.base, 2_00);
  assert.strictEqual(st.reload.daily.cap, Math.floor(1000_00 * 0.06 * 0.05)); // 3 Coins
  assert.strictEqual(st.reload.daily.amount, 2_00);
  const r = await p.c('/api/rewards/reload/daily', { method: 'POST' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(bal(p.id), 2_00);
  assert.strictEqual((await p.c('/api/rewards/reload/daily', { method: 'POST' })).status, 409);
  const wk = await p.c('/api/rewards/reload/weekly', { method: 'POST' });
  assert.strictEqual(wk.data.amount, 3_00, 'weekly 12 Coins capped at 5% of 6% of 1,000');

  const low = await player('Low', { level: 2 });
  const l = await low.c('/api/rewards/reload/daily', { method: 'POST' });
  assert.strictEqual(l.status, 403); assert.match(l.data.error, /level 5/);
  const idle = await player('Idl', { level: 50, recentWager: 0 });
  const i = await idle.c('/api/rewards/reload/daily', { method: 'POST' });
  assert.strictEqual(i.status, 403); assert.match(i.data.error, /Wager/);
  ledgerOk();
});

test('daily case: provably fair draw, once a day, needs a deposit and a level', async () => {
  const p = await player('Kai', { level: 1 });
  const r = await p.c('/api/rewards/case', { method: 'POST' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(config.dailyCase.prizes.some(([c]) => c === r.data.amount));
  assert.strictEqual(bal(p.id), r.data.amount);
  assert.strictEqual(r.data.nonce, 0);
  assert.strictEqual((await p.c('/api/rewards/case', { method: 'POST' })).status, 409);
  const st = (await p.c('/api/rewards')).data;
  assert.strictEqual(st.dailyCase.opened.amount, r.data.amount);
  const noDep = await player('Nod', { level: 1, deposit: false });
  assert.strictEqual((await noDep.c('/api/rewards/case', { method: 'POST' })).status, 403);
  const lvl0 = await player('Zed', { level: 0 });
  assert.strictEqual((await lvl0.c('/api/rewards/case', { method: 'POST' })).status, 403);
  ledgerOk();
});

test('achievements: unlock from real play, claim once, locked ones refused', async () => {
  const p = await player('Ach', { level: 3, recentWager: 0 });
  let list = (await p.c('/api/rewards')).data.achievements;
  assert.strictEqual(list.find((a) => a.id === 'first_bet').done, false);
  assert.strictEqual((await p.c('/api/rewards/achievements/first_bet/claim', { method: 'POST' })).status, 403);
  addBet(p.id, 'dice', 1_00, 15_00); // 15x
  list = (await p.c('/api/rewards')).data.achievements;
  assert.strictEqual(list.find((a) => a.id === 'multi_10x').done, true);
  assert.strictEqual(list.find((a) => a.id === 'multi_100x').done, false);
  const c1 = await p.c('/api/rewards/achievements/multi_10x/claim', { method: 'POST' });
  assert.strictEqual(c1.status, 200, JSON.stringify(c1.data));
  assert.strictEqual(c1.data.amount, config.achievements.rewards.multi_10x);
  assert.strictEqual((await p.c('/api/rewards/achievements/multi_10x/claim', { method: 'POST' })).status, 409);
  assert.strictEqual((await p.c('/api/rewards/achievements/nope/claim', { method: 'POST' })).status, 404);
  ledgerOk();
});

test('admin settings: saved, applied at once, validated, audited; players cannot use the admin endpoints', async () => {
  const adm = await admin();
  const player1 = await player('Joe');
  assert.strictEqual((await player1.c('/api/admin/rewards')).status, 403);
  assert.strictEqual((await player1.c('/api/admin/promos', { method: 'POST', body: { code: 'HACK', amount: 1000 } })).status, 403);
  assert.strictEqual((await player1.c('/api/admin/rain/start', { method: 'POST', body: { coins: 1000 } })).status, 403);

  const view = await adm.c('/api/admin/rewards');
  assert.strictEqual(view.status, 200);
  assert.ok(view.data.settings.find((s) => s.section === 'rain'));
  const before = config.rain.potCoins;
  const s = await adm.c('/api/admin/rewards/settings/rain', { method: 'POST', body: { values: { potCoins: '25', everyMinutes: 45 } } });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));
  assert.deepStrictEqual([config.rain.potCoins, config.rain.everyMinutes], [25_00, 45]);
  const bad = await adm.c('/api/admin/rewards/settings/rain', { method: 'POST', body: { values: { everyMinutes: 1 } } });
  assert.strictEqual(bad.status, 400);
  const prizes = await adm.c('/api/admin/rewards/settings/races', { method: 'POST', body: { values: { 'daily.prizes': '100, 50, 25' } } });
  assert.strictEqual(prizes.status, 200);
  assert.deepStrictEqual(config.races.daily.prizes, [100_00, 50_00, 25_00]);
  const tiers = await adm.c('/api/admin/rewards/settings/reload', { method: 'POST', body: { values: { daily: '10: 2, 5: 1' } } });
  assert.strictEqual(tiers.status, 200);
  assert.deepStrictEqual(config.reload.daily, [[5, 100], [10, 200]]);
  // Reload from the database on restart.
  config.rain.potCoins = before;
  require('../src/rewards').loadSettings(db);
  assert.strictEqual(config.rain.potCoins, 25_00);
  assert.ok(db.prepare("SELECT 1 FROM audit_log WHERE action = 'reward_settings_changed'").get());
});
