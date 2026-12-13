const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const { totp } = require('../src/providers/totp');

let server, base, db;
test.before(async () => {
  // Short crash rounds so the shared-round test runs in a couple of seconds.
  Object.assign(require('../src/config').crash, { bettingSeconds: 1 });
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
    return { status: res.status, data: ct.includes('json') ? await res.json() : await res.arrayBuffer() };
  };
}
const person = (email, dob = '1990-05-01') => ({ firstName: 'Ann', lastName: 'Test', email, password: 'longpassword', dateOfBirth: dob, addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true });

test('full player journey', async () => {
  const c = client();
  const under = new Date(); under.setFullYear(under.getFullYear() - 17);
  assert.strictEqual((await c('/api/signup', { method: 'POST', body: person('kid@x.dk', under.toISOString().slice(0, 10)) })).status, 400);
  const s = await c('/api/signup', { method: 'POST', body: person('ann@x.dk') });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));

  // Deposit 600 Coins (50 USD) in BTC, confirm via signed mock webhook -> +600 and +600 welcome bonus
  assert.strictEqual((await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 100 } })).status, 400); // under the 120 Coin minimum
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 600 } });
  assert.strictEqual(d.status, 200, JSON.stringify(d.data));
  const conf = await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  assert.deepStrictEqual([conf.data.credited, conf.data.bonus.amount], [60000, 60000]);
  // Replaying the same webhook doesn't double credit
  const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(d.data.id);
  const ipn = new MockPaymentProvider().fakeDepositIpn(dep.provider_id, dep.id, dep.coins_requested);
  const replay = await fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: ipn.headers, body: ipn.body }).then((r) => r.json());
  assert.ok(replay.duplicate);
  const forged = await fetch(base + '/api/webhooks/payments/deposit', { method: 'POST', headers: { 'x-mock-signature': 'nope' }, body: ipn.body });
  assert.strictEqual(forged.status, 400);
  assert.strictEqual((await c('/api/me')).data.balance, 120000);

  // Bonus max-bet rule
  assert.strictEqual((await c('/api/games/roulette/bet', { method: 'POST', body: { color: 'red', amount: 121 } })).status, 400);
  // Games
  const r = await c('/api/games/roulette/bet', { method: 'POST', body: { color: 'red', amount: 1 } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.bets.red.find((b) => b.mine), { id: r.data.bets.red.find((b) => b.mine).id, name: 'Ann T.', amount: 100, mine: true });
  // Red + black hedging is blocked while the bonus is active
  assert.strictEqual((await c('/api/games/roulette/bet', { method: 'POST', body: { color: 'black', amount: 1 } })).status, 400);
  const pub = await fetch(base + '/api/games/roulette/state').then((x) => x.json());
  assert.strictEqual(pub.bets.red[0].mine, false);
  assert.strictEqual(pub.round.serverSeed, undefined);
  // Crash: shared round. Bet in the window, then cash out by hand once it flies.
  const crashState = async (v) => (await c(`/api/games/crash/state${v ? `?v=${v}` : ''}`)).data;
  let cs = await crashState();
  while (cs.round.phase !== 'betting' || cs.round.bettingEndsAt - cs.serverTime < 300) cs = await crashState(cs.version);
  const cb = await c('/api/games/crash/bet', { method: 'POST', body: { amount: 1 } });
  assert.strictEqual(cb.status, 200, JSON.stringify(cb.data));
  assert.strictEqual(cb.data.me.amount, 100);
  assert.strictEqual((await c('/api/games/crash/bet', { method: 'POST', body: { amount: 1 } })).status, 400);
  cs = cb.data;
  while (cs.round.phase === 'betting') cs = await crashState(cs.version);
  assert.strictEqual(cs.round.crashPoint, undefined, 'crash point must stay hidden while running');
  const co = await c('/api/games/crash/cashout', { method: 'POST' });
  if (co.status === 200) assert.strictEqual(co.data.me.payout, Math.round(100 * co.data.me.cashedOutAt));
  else assert.match(co.data.error, /crashed/);
  const flown = cs.round.id;
  while (cs.lastCrash?.id !== flown) cs = await crashState(cs.version);
  assert.strictEqual(cs.round.phase, 'betting', 'the next round opens for bets at the crash');
  assert.ok(cs.lastCrash.crashPoint >= 1 && cs.lastCrash.serverSeed);
  const ba = await c('/api/games/baccarat', { method: 'POST', body: { side: 'banker', amount: 1 } });
  assert.ok(['player', 'banker', 'tie'].includes(ba.data.winner));
  let bj = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1 } })).data;
  while (bj.status === 'active') bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: bj.insuranceOffered ? 'noinsurance' : 'stand' } })).data;
  assert.ok(bj.outcome);

  // Ledger always matches the balance
  const me = (await c('/api/me')).data;
  const sum = db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s;
  assert.strictEqual(sum, me.balance);
  // blackjack counts 10% towards wagering, baccarat 20%, everything else 100%
  assert.strictEqual(me.bonus.wagered, 200 + 20 + 10);

  // Baccarat with side bets
  const bs = await c('/api/games/baccarat', { method: 'POST', body: { bets: { player: 1, playerPair: 1, perfectPair: 1 } } });
  assert.strictEqual(bs.data.stake, 300);
  assert.strictEqual(bs.data.payout, Object.values(bs.data.bets).reduce((s, b) => s + b.payout, 0));

  // Withdrawal blocked until KYC
  const addr = 'bc1qexampleaddress0000000000000000000';
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 240, address: addr } })).status, 403);

  // KYC: upload, reject HTML disguised as PNG, submit
  const up = async (docType, buf, name) => { const f = new FormData(); f.append('docType', docType); f.append('file', new Blob([buf], { type: 'image/png' }), name); return c('/api/kyc/documents', { method: 'POST', form: f }); };
  assert.strictEqual((await up('id_document', Buffer.from('<html>'), 'x.png')).status, 400);
  assert.strictEqual((await c('/api/kyc/submit', { method: 'POST' })).status, 400);
  const pdf = Buffer.from('%PDF-1.4 passport scan');
  for (const t of ['id_document', 'proof_of_address', 'selfie']) assert.strictEqual((await up(t, pdf, `${t}.pdf`)).status, 200);
  assert.strictEqual((await c('/api/kyc/submit', { method: 'POST' })).data.status, 'pending');
  // stored encrypted on disk
  const files = fs.readdirSync(process.env.KYC_STORAGE_DIR);
  assert.ok(files.every((f) => !fs.readFileSync(path.join(process.env.KYC_STORAGE_DIR, f)).includes('passport')));

  // Non-admin can't reach admin; admin approves
  assert.strictEqual((await c('/api/admin/kyc')).status, 403);
  const admin = client();
  await admin('/api/signup', { method: 'POST', body: person('boss@x.dk') });
  db.prepare("UPDATE users SET is_admin = 1 WHERE email = 'boss@x.dk'").run();
  // Admin area is closed until 2FA is on
  const no2fa = await admin('/api/admin/kyc');
  assert.strictEqual(no2fa.status, 403);
  assert.ok(no2fa.data.mfaSetupRequired);
  const setup = (await admin('/api/account/2fa/setup', { method: 'POST' })).data;
  assert.strictEqual((await admin('/api/account/2fa/enable', { method: 'POST', body: { code: '000000' } })).status, 400);
  assert.strictEqual((await admin('/api/account/2fa/enable', { method: 'POST', body: { code: totp(setup.secret) } })).status, 200);
  // Admin balance adjustment
  assert.strictEqual((await c(`/api/admin/users/1/adjust`, { method: 'POST', body: { coins: 5, reason: 'x' } })).status, 403);
  const found = (await admin('/api/admin/users?q=ann@')).data;
  assert.strictEqual(found.length, 1);
  const before = (await c('/api/me')).data.balance;
  assert.strictEqual((await admin(`/api/admin/users/${found[0].id}/adjust`, { method: 'POST', body: { coins: 25, reason: '' } })).status, 400);
  const adj = await admin(`/api/admin/users/${found[0].id}/adjust`, { method: 'POST', body: { coins: 25, reason: 'Test gift' } });
  assert.strictEqual(adj.data.balance, before + 2500);
  await admin(`/api/admin/users/${found[0].id}/adjust`, { method: 'POST', body: { coins: -25, reason: 'Undo' } });
  assert.strictEqual((await admin(`/api/admin/users/${found[0].id}/adjust`, { method: 'POST', body: { coins: -2e7, reason: 'too much' } })).status, 400);
  const q = (await admin('/api/admin/kyc')).data;
  assert.strictEqual(q.length, 1);
  const doc = await admin(`/api/admin/kyc/documents/${q[0].documents[0].id}`);
  assert.strictEqual(Buffer.from(doc.data).toString(), '%PDF-1.4 passport scan');
  assert.strictEqual((await admin(`/api/admin/kyc/${q[0].id}`, { method: 'POST', body: { decision: 'approved' } })).status, 200);

  // Still blocked by active bonus; forfeit, then withdraw. Payouts are manual: every request waits for an admin.
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 240, address: addr } })).status, 403);
  await c('/api/bonus/forfeit', { method: 'POST' });
  const held = (await c('/api/me')).data.balance;
  // The deposit isn't wagered 3x yet, so the 15% fee has to be accepted (quote first, like the wallet page does).
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'BTC', coins: 240, address: addr } })).status, 409);
  const wd = async (body) => c('/api/wallet/withdraw', { method: 'POST', body: { ...body, acceptFee: (await c(`/api/wallet/withdraw-quote?coins=${body.coins}`)).data.fee } });
  const w = await wd({ currency: 'BTC', coins: 240, address: addr });
  assert.strictEqual(w.data.status, 'pending_review', JSON.stringify(w.data));
  assert.strictEqual(w.data.fee, 3600);
  assert.strictEqual((await c('/api/me')).data.balance, held - 24000); // Coins are held while it waits
  assert.strictEqual((await admin(`/api/admin/withdrawals/${w.data.id}/approve`, { method: 'POST' })).status, 409); // no automatic sending
  const queueRow = (await admin('/api/admin/withdrawals')).data.withdrawals.find((x) => x.id === w.data.id);
  assert.strictEqual(queueRow.email, 'ann@x.dk');
  assert.ok(queueRow.deposited > 0 && queueRow.wagered > 0);
  assert.strictEqual((await admin(`/api/admin/withdrawals/${w.data.id}/mark-sent`, { method: 'POST', body: { txHash: 'not a hash!' } })).status, 400);
  const tx = 'a'.repeat(64);
  assert.strictEqual((await admin(`/api/admin/withdrawals/${w.data.id}/mark-sent`, { method: 'POST', body: { txHash: tx } })).status, 200);
  const mine = (await c('/api/wallet')).data.withdrawals.find((x) => x.id === w.data.id);
  assert.deepStrictEqual([mine.status, mine.tx_hash], ['sent', tx]);
  assert.strictEqual((await c(`/api/wallet/withdrawals/${w.data.id}/cancel`, { method: 'POST' })).status, 409);

  db.prepare('UPDATE users SET balance = balance + 1000000 WHERE id = ?').run(me.id); // test-only top up
  const trc = 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf';
  assert.strictEqual((await c('/api/wallet/withdraw', { method: 'POST', body: { currency: 'USDT', coins: 600, address: addr } })).status, 400); // BTC address on Tron
  const big = await wd({ currency: 'USDT', coins: 600, address: trc });
  assert.strictEqual(big.data.status, 'pending_review');
  assert.strictEqual((await admin(`/api/admin/withdrawals/${big.data.id}/reject`, { method: 'POST', body: {} })).status, 400); // reason required
  const rej = await admin(`/api/admin/withdrawals/${big.data.id}/reject`, { method: 'POST', body: { note: 'AML' } });
  assert.strictEqual(rej.status, 200);
  const after = (await c('/api/me')).data.balance;
  const rows = db.prepare("SELECT type FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(me.id);
  assert.strictEqual(rows.type, 'withdrawal_refund');
  assert.strictEqual((await c('/api/wallet')).data.withdrawals.find((x) => x.id === big.data.id).note, 'AML');
  // The player can cancel a request nobody has acted on yet
  const small = await wd({ currency: 'USDT', coins: 300, address: trc });
  assert.strictEqual((await c(`/api/wallet/withdrawals/${small.data.id}/cancel`, { method: 'POST' })).status, 200);
  assert.strictEqual((await c('/api/me')).data.balance, after);
  assert.ok(after > 0);
});

test('dice and plinko', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('dice@x.dk'), welcomeBonus: false } });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 1200 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  const cfg = (await c('/api/config')).data;
  assert.strictEqual(cfg.plinko.extreme.multipliers[0], 10000);
  assert.strictEqual(cfg.plinko.normal[16].hard.length, 17);

  // Dice: bad input rejected, valid bets settle with the right multiplier
  assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { amount: 1, direction: 'sideways', target: 50 } })).status, 400);
  assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { amount: 1, direction: 'under', target: 99 } })).status, 400); // 99% chance > max
  const dr = (await c('/api/games/dice', { method: 'POST', body: { amount: 1, direction: 'over', target: 49.99 } })).data;
  assert.strictEqual(dr.chance, 50); assert.strictEqual(dr.multiplier, 1.88);
  assert.strictEqual(dr.win, dr.roll > 49.99);
  assert.strictEqual(dr.payout, dr.win ? 188 : 0);
  assert.strictEqual(dr.balance, (await c('/api/me')).data.balance);
  assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { amount: 1, direction: 'under', target: 94 } })).status, 400); // would pay under 1x

  // Plinko: every mode settles on a slot from its board
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 1, risk: 'insane', rows: 16 } })).status, 400);
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 1, risk: 'easy', rows: 10 } })).status, 400);
  for (const body of [{ risk: 'easy', rows: 8 }, { risk: 'hard', rows: 16 }, { mode: 'extreme' }]) {
    const p = (await c('/api/games/plinko', { method: 'POST', body: { amount: 1, ...body } })).data;
    const board = body.mode ? cfg.plinko.extreme.multipliers : cfg.plinko.normal[body.rows][body.risk];
    assert.strictEqual(p.path.length, board.length - 1);
    assert.strictEqual(p.multiplier, board[p.slot]);
    assert.strictEqual(p.payout, Math.floor(100 * p.multiplier));
  }

  // Plinko: several balls in one click, each its own bet
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 1, risk: 'easy', rows: 8, count: 0 } })).status, 400);
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 1, risk: 'easy', rows: 8, count: 101 } })).status, 400);
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 1, risk: 'easy', rows: 8, count: 2.5 } })).status, 400);
  const before = (await c('/api/me')).data.balance;
  assert.strictEqual((await c('/api/games/plinko', { method: 'POST', body: { amount: 20, risk: 'easy', rows: 8, count: 100 } })).status, 400); // 2,000 Coins > balance
  assert.strictEqual((await c('/api/me')).data.balance, before); // nothing taken
  const batch = (await c('/api/games/plinko', { method: 'POST', body: { amount: 1.5, risk: 'easy', rows: 8, count: 46 } })).data;
  assert.strictEqual(batch.drops.length, 46);
  assert.strictEqual(batch.totalBet, 46 * 150);
  assert.strictEqual(batch.totalPayout, batch.drops.reduce((a, x) => a + x.payout, 0));
  assert.strictEqual(batch.balance, before - batch.totalBet + batch.totalPayout);
  assert.strictEqual(new Set(batch.drops.map((x) => x.nonce)).size, 46);

  const me = (await c('/api/me')).data;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM bets WHERE user_id = ? AND game = 'plinko'").get(me.id).n, 49);
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM bets WHERE user_id = ? AND game = 'dice'").get(me.id).n, 1);
});

test('blackjack splits and side bets keep the ledger straight', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('split@x.dk') });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 2400 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  const rules = (await c('/api/games/blackjack/rules')).data;
  assert.strictEqual(rules.sideBets.perfectPairs.perfect, 25);
  assert.strictEqual(rules.sideBets.twentyOnePlus3.suitedTrips, 100);

  assert.strictEqual((await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1, perfectPairs: 0.01 } })).status, 400);
  let splits = 0, sideBets = 0;
  for (let i = 0; i < 300 && splits < 2; i++) {
    let bj = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1, perfectPairs: 1, twentyOnePlus3: 1 } })).data;
    assert.ok(bj.side.perfectPairs && bj.side.twentyOnePlus3, JSON.stringify(bj));
    sideBets++;
    if (bj.canSplit) {
      bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: 'split' } })).data;
      assert.strictEqual(bj.hands.length, 2);
      assert.strictEqual(bj.amount, 400);
      assert.strictEqual((await c('/api/games/blackjack/action', { method: 'POST', body: { action: 'split' } })).status, bj.status === 'active' ? 400 : 404);
      splits++;
    }
    while (bj.status === 'active') bj = (await c('/api/games/blackjack/action', { method: 'POST', body: { action: bj.insuranceOffered ? 'noinsurance' : bj.canDouble ? 'double' : 'stand' } })).data;
    assert.ok(bj.outcome);
    const handsPay = bj.hands.reduce((s, h) => s + h.payout, 0);
    const sidePay = (bj.side.perfectPairs?.payout || 0) + (bj.side.twentyOnePlus3?.payout || 0);
    assert.strictEqual(bj.payout, handsPay + sidePay);
  }
  assert.ok(splits > 0, 'expected at least one pair in 300 hands');
  const me = (await c('/api/me')).data;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
  const bets = db.prepare("SELECT SUM(amount) AS a, SUM(payout) AS p FROM bets WHERE user_id = ? AND game = 'blackjack'").get(me.id);
  const tx = db.prepare("SELECT SUM(CASE WHEN type = 'bet' THEN -amount ELSE 0 END) AS a, SUM(CASE WHEN type = 'win' THEN amount ELSE 0 END) AS p FROM transactions WHERE user_id = ?").get(me.id);
  assert.deepStrictEqual([bets.a, bets.p], [tx.a, tx.p]);
  assert.ok(sideBets > 0);
});

test('blackjack offers insurance on a dealer ace and pays it 2:1', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: person('insure@x.dk') });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 3600 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  const act = async (action) => c('/api/games/blackjack/action', { method: 'POST', body: { action } });
  let offers = 0;
  for (let i = 0; i < 400 && offers < 4; i++) {
    let bj = (await c('/api/games/blackjack/start', { method: 'POST', body: { amount: 1 } })).data;
    if (bj.dealer[0].rank !== 'A') {
      assert.strictEqual(bj.insuranceOffered, false);
      if (bj.status === 'active') assert.strictEqual((await act('insurance')).status, 400);
    } else {
      offers++;
      assert.strictEqual(bj.status, 'active', 'the dealer peeks only after insurance is settled');
      assert.strictEqual(bj.insuranceOffered, true);
      assert.strictEqual(bj.insuranceCost, 50);
      assert.ok(bj.dealer[1].hidden);
      assert.strictEqual((await act('hit')).status, 400);
      const take = offers % 2 === 1;
      bj = (await act(take ? 'insurance' : 'noinsurance')).data;
      assert.strictEqual(bj.insuranceOffered, false);
      if (take) {
        assert.strictEqual(bj.amount, 150);
        assert.strictEqual(bj.insurance.payout, bj.insurance.won ? 150 : 0);
      }
      if (bj.insurance.won) assert.strictEqual(bj.status, 'settled');
    }
    while (bj.status === 'active') bj = (await act('stand')).data;
    const handsPay = bj.hands.reduce((s, h) => s + h.payout, 0);
    assert.strictEqual(bj.payout, handsPay + (bj.insurance?.payout || 0));
  }
  assert.ok(offers > 0, 'expected a dealer ace in 400 hands');
  const me = (await c('/api/me')).data;
  assert.strictEqual(db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(me.id).s, me.balance);
  const bets = db.prepare("SELECT SUM(amount) AS a, SUM(payout) AS p FROM bets WHERE user_id = ? AND game = 'blackjack'").get(me.id);
  const tx = db.prepare("SELECT SUM(CASE WHEN type = 'bet' THEN -amount ELSE 0 END) AS a, SUM(CASE WHEN type = 'win' THEN amount ELSE 0 END) AS p FROM transactions WHERE user_id = ?").get(me.id);
  assert.deepStrictEqual([bets.a, bets.p], [tx.a, tx.p]);
});

test('lobby live bets feed is public and shows names as First L.', async () => {
  const c = client();
  await c('/api/signup', { method: 'POST', body: { ...person('feed@x.dk'), welcomeBonus: false } });
  const d = await c('/api/wallet/deposit', { method: 'POST', body: { currency: 'BTC', coins: 600 } });
  await c('/api/dev/confirm-deposit', { method: 'POST', body: { id: d.data.id } });
  await c('/api/games/dice', { method: 'POST', body: { amount: '1.00', direction: 'over', target: 50.49 } });
  const anon = client();
  const r = await anon('/api/bets/live');
  assert.strictEqual(r.status, 200);
  const row = r.data.all.find((b) => b.game === 'dice');
  assert.ok(row, 'dice bet is in the feed');
  assert.strictEqual(row.name, 'Ann T.');
  assert.strictEqual(row.amount, 100);
  assert.ok(!('user_id' in row) && !('email' in row));
  assert.ok(Array.isArray(r.data.big));
});
