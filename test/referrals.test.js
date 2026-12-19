const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-ref-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const config = require('../src/config');
const vip = require('../src/vip');
const referrals = require('../src/referrals');
const ledger = require('../src/ledger');
const { openDb, tx } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');

const addUser = (db, email, address = 'Street 1') => Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country)
  VALUES (?, 'x', 'Ann', 'Test', '1990-01-01', ?, 'Aarhus', '8000', 'DK')`).run(email, address).lastInsertRowid);

test('the house always keeps at least half of its edge', () => {
  assert.strictEqual(config.vip.perks.length, config.vip.tiers.length);
  const topRakeback = Math.max(...config.rakeback.weekly.map((r) => r[1]));
  for (const p of config.vip.perks) {
    const giveback = topRakeback + p.rakebackBoost + p.levelUp + config.vip.tierUp + config.referrals.commission;
    assert.ok(giveback <= 50, `perks ${JSON.stringify(p)} give back ${giveback}% of the edge`);
  }
  // Perks never get worse as tiers go up.
  for (let i = 1; i < config.vip.perks.length; i++) {
    assert.ok(config.vip.perks[i].rakebackBoost >= config.vip.perks[i - 1].rakebackBoost);
    assert.ok(config.vip.perks[i].levelUp >= config.vip.perks[i - 1].levelUp);
  }
});

test('level-up and tier-up rewards: share of the edge, paid at the new level, claimable once', () => {
  const db = openDb(path.join(tmp, 'vip.db'));
  const id = addUser(db, 'v@x.dk');
  tx(db, () => ledger.post(db, id, 'admin_adjustment', 100_000_00, 'test'));
  const t = Date.UTC(2026, 11, 8);
  // 100 Coins on dice: level 0, not there yet (level 1 = 120). 6 Coins edge -> 0.25% = 0.015 level-up, 0.5% = 0.03 tier-up building.
  tx(db, () => vip.onWager(db, id, 100_00, 'dice', t));
  let s = vip.status(db, id, t);
  assert.strictEqual(s.level, 0);
  assert.deepStrictEqual([s.rewards.available, s.rewards.pendingLevel, s.rewards.pendingTier], [0, 1, 3]);
  // 20 more: level 1, Bronze. Edge so far 7.20: level-up 0.25% = 0.018, tier-up 0.5% = 0.036 (paid in whole cents when claimed).
  tx(db, () => vip.onWager(db, id, 20_00, 'dice', t));
  s = vip.status(db, id, t);
  assert.strictEqual(s.level, 1);
  assert.strictEqual(s.tier.name, 'Bronze');
  assert.strictEqual(s.rewards.available, 5); // 0.054
  assert.deepStrictEqual(s.rewards.recent.map((r) => [r.kind, r.level, r.amount]), [['tier', 1, 3], ['level', 1, 1]]);
  // Up to Silver (level 10 = 12,000 Coins) in one bet: level-up = 0.25% and tier-up = 0.5% of 11,880 x 6% edge.
  tx(db, () => vip.onWager(db, id, 11_880_00, 'dice', t));
  s = vip.status(db, id, t);
  assert.strictEqual(s.tier.name, 'Silver');
  assert.strictEqual(s.perks.rakebackBoost, 0.5);
  assert.strictEqual(s.rakeback.share, s.rakeback.baseShare + 0.5);
  assert.deepStrictEqual(s.rewards.recent.slice(0, 2).map((r) => [r.kind, r.amount]), [['tier', 356], ['level', 178]]);
  assert.strictEqual(s.rewards.available, 540);
  // Silver rakeback on the next bet: 12,000 wagered this week puts the base on 4%, plus Silver's 0.5 point = 4.5%.
  assert.strictEqual(s.rakeback.share, 4.5);
  const rbBefore = s.rakeback.available;
  tx(db, () => vip.onWager(db, id, 100_00, 'dice', t));
  assert.strictEqual(vip.status(db, id, t).rakeback.available - rbBefore, 27);
  // Blackjack (0.5% edge) builds rewards 12x slower: 1,200 Coins there = 100 Coins on a 6% game.
  const row = () => db.prepare('SELECT levelup_milli FROM user_vip WHERE user_id = ?').get(id).levelup_milli;
  const m0 = row();
  tx(db, () => vip.onWager(db, id, 1_200_00, 'blackjack', t));
  const m1 = row();
  tx(db, () => vip.onWager(db, id, 100_00, 'dice', t));
  assert.strictEqual(m1 - m0, row() - m1);

  const before = ledger.balance(db, id);
  const avail = vip.status(db, id, t).rewards.available;
  const r = tx(db, () => vip.claimRewards(db, id));
  assert.strictEqual(r.claimed, avail);
  assert.strictEqual(ledger.balance(db, id), before + avail);
  assert.throws(() => tx(db, () => vip.claimRewards(db, id)), /No VIP rewards/);
  assert.ok(ledger.audit(db).ok);
});

test('referral link, commission and claim; self-referral refused', () => {
  const db = openDb(path.join(tmp, 'ref.db'));
  const a = addUser(db, 'a@x.dk', 'Road 9');
  const b = addUser(db, 'b@x.dk', 'Lane 3');
  const code = referrals.codeFor(db, a);
  assert.match(code, /^[A-Z2-9]{8}$/);
  assert.strictEqual(referrals.codeFor(db, a), code);
  assert.throws(() => referrals.link(db, a, code), /own code/);
  assert.throws(() => referrals.link(db, b, 'NOPE1234'), /not found/);

  // Same postal address: refused (case and punctuation ignored).
  const c = addUser(db, 'c@x.dk', 'ROAD 9.');
  assert.throws(() => referrals.link(db, c, code), /can't be used/);
  // Shared IP with the referrer: refused.
  db.prepare("INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at, ip) VALUES ('h1', ?, 0, 0, '10.0.0.5')").run(a);
  const d = addUser(db, 'd@x.dk', 'Other 1');
  assert.throws(() => referrals.link(db, d, code, { ip: '10.0.0.5' }), /can't be used/);
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'referral_refused'").get().n >= 2);

  assert.strictEqual(referrals.link(db, b, code.toLowerCase(), { ip: '10.0.0.9' }).referrer, 'Ann T.');
  assert.throws(() => referrals.link(db, b, code), /already has a referrer/);
  // Cycle: a can't become b's referral.
  const codeB = referrals.codeFor(db, b);
  assert.throws(() => referrals.link(db, a, codeB), /referred this player/);

  // b bets 1,000 Coins on roulette: 60 Coins edge x 10% = 6 Coins to a. Blackjack: 1,000 x 0.5% x 10% = 0.50.
  tx(db, () => ledger.post(db, b, 'admin_adjustment', 5_000_00, 'test'));
  tx(db, () => { vip.onWager(db, b, 1_000_00, 'roulette'); vip.onWager(db, b, 1_000_00, 'blackjack'); });
  let s = referrals.status(db, a);
  assert.deepStrictEqual([s.referrals, s.wagered, s.available, s.earned, s.depositors], [1, 2_000_00, 650, 650, 0]);
  assert.strictEqual(s.list[0].name, 'Ann T.');
  assert.strictEqual(s.list[0].commission, 650);
  // A player with no referrer earns nobody anything.
  tx(db, () => vip.onWager(db, a, 1_000_00, 'roulette'));
  assert.strictEqual(referrals.status(db, a).available, 650);

  const before = ledger.balance(db, a);
  assert.strictEqual(tx(db, () => referrals.claim(db, a)).claimed, 650);
  assert.strictEqual(ledger.balance(db, a), before + 650);
  s = referrals.status(db, a);
  assert.deepStrictEqual([s.available, s.claimed, s.earned], [0, 650, 650]);
  assert.throws(() => tx(db, () => referrals.claim(db, a)), /No commission/);
  assert.ok(ledger.audit(db).ok);

  // Custom codes
  assert.throws(() => referrals.setCode(db, b, 'a b'), /4 to 16/);
  assert.throws(() => referrals.setCode(db, b, code.toLowerCase()), /taken/);
  assert.deepStrictEqual(referrals.setCode(db, b, 'Bobby_7'), { code: 'Bobby_7' });
});

test('late code entry: only before a deposit and within the first days', () => {
  const db = openDb(path.join(tmp, 'late.db'));
  const a = addUser(db, 'a@x.dk', 'Road 9');
  const code = referrals.codeFor(db, a);
  const old = addUser(db, 'old@x.dk', 'Old 1');
  db.prepare("UPDATE users SET created_at = datetime('now', '-8 days') WHERE id = ?").run(old);
  assert.throws(() => referrals.link(db, old, code, { late: true }), /first 7 days/);
  const dep = addUser(db, 'dep@x.dk', 'Dep 1');
  db.prepare("INSERT INTO deposits (user_id, currency, coins_requested, coins_credited, status) VALUES (?, 'BTC', 100, 100, 'credited')").run(dep);
  assert.throws(() => referrals.link(db, dep, code, { late: true }), /before your first deposit/);
  assert.strictEqual(referrals.status(db, dep).canAddCode, false);
  const fresh = addUser(db, 'fresh@x.dk', 'Fresh 1');
  assert.strictEqual(referrals.status(db, fresh).canAddCode, true);
  referrals.link(db, fresh, code, { late: true });
  const st = referrals.status(db, fresh);
  assert.deepStrictEqual([st.canAddCode, st.referredBy.name], [false, 'Ann T.']);
});

test('API: signup with ?ref code, affiliate dashboard, rewards claim', async () => {
  const db = openDb(path.join(tmp, 'api.db'));
  const server = createApp({ db, payments: new MockPaymentProvider() }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (p, { method = 'GET', body } = {}) => {
      const headers = { cookie };
      if (body !== undefined) headers['content-type'] = 'application/json';
      const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const sc = res.headers.get('set-cookie');
      if (sc) cookie = sc.split(';')[0];
      return { status: res.status, data: await res.json() };
    };
  };
  const person = (email, addressLine1, extra = {}) => ({ firstName: 'Ref', lastName: 'Er', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1, city: 'Aarhus', postalCode: '8000', country: 'DK', acceptTerms: true, ...extra });
  try {
    const a = client(), b = client(), c = client();
    await a('/api/signup', { method: 'POST', body: person('aff@x.dk', 'Road 1') });
    const dash = (await a('/api/affiliate')).data;
    assert.strictEqual(dash.commission, 10);
    assert.strictEqual(dash.referrals, 0);
    assert.strictEqual((await a('/api/affiliate/code', { method: 'POST', body: { code: 'ANNSPINS' } })).data.code, 'ANNSPINS');

    // Every test client signs up from 127.0.0.1, so the same-IP guard refuses the link but the account is still made.
    const blocked = await c('/api/signup', { method: 'POST', body: person('same@x.dk', 'Road 2', { referralCode: 'annspins' }) });
    assert.strictEqual(blocked.status, 200);
    assert.deepStrictEqual(blocked.data.referral, { linked: false, error: 'This code can\'t be used from your account' });

    config.referrals.blockSameIp = false;
    const s = await b('/api/signup', { method: 'POST', body: person('ref@x.dk', 'Road 3', { referralCode: 'annspins' }) });
    assert.deepStrictEqual(s.data.referral, { linked: true, referrer: 'Ref E.' });
    const bid = db.prepare("SELECT id FROM users WHERE email = 'ref@x.dk'").get().id;
    tx(db, () => ledger.post(db, bid, 'admin_adjustment', 6_000_00, 'test'));
    for (let i = 0; i < 5; i++) assert.strictEqual((await b('/api/games/dice', { method: 'POST', body: { direction: 'under', target: 50, amount: 240 } })).status, 200);
    const d2 = (await a('/api/affiliate')).data;
    assert.deepStrictEqual([d2.referrals, d2.wagered, d2.available], [1, 1_200_00, 720]); // 1,200 x 6% x 10%
    assert.strictEqual((await a('/api/affiliate/claim', { method: 'POST' })).data.claimed, 720);
    assert.strictEqual((await b('/api/affiliate')).data.referredBy.name, 'Ref E.');
    assert.strictEqual((await b('/api/affiliate/referrer', { method: 'POST', body: { code: 'annspins' } })).status, 403);

    // b reached level 3 (1,200 Coins): Bronze rewards are claimable.
    const v = (await b('/api/vip')).data;
    assert.strictEqual(v.level, 3);
    assert.ok(v.rewards.available > 0);
    const cl = await b('/api/vip/rewards/claim', { method: 'POST' });
    assert.strictEqual(cl.data.claimed, v.rewards.available);
    assert.strictEqual((await b('/api/vip/rewards/claim', { method: 'POST' })).status, 400);
  } finally { config.referrals.blockSameIp = true; server.close(); }
});
