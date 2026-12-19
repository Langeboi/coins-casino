const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fair = require('../src/fair');
const { crashPoint, multiplierAt, msToReach } = require('../src/games/crash');
const { colorOf } = require('../src/games/roulette');
const { deal, multipliers, settle, parseBets } = require('../src/games/baccarat');
const { score } = require('../src/games/blackjack');
const { totp } = require('../src/providers/totp');
const { NowPaymentsProvider, sortDeep } = require('../src/providers/payments');
const { sniff } = require('../src/kyc');
const dice = require('../src/games/dice');
const plinko = require('../src/games/plinko');

test('provably fair floats are deterministic and in [0,1)', () => {
  const a = fair.take('s', 'c', 1, 20), b = fair.take('s', 'c', 1, 20);
  assert.deepStrictEqual(a, b);
  assert.ok(a.every((f) => f >= 0 && f < 1));
  assert.notDeepStrictEqual(a, fair.take('s', 'c', 2, 20));
});

test('roulette wheel has 7 red, 7 black, 1 green', () => {
  const counts = { red: 0, black: 0, green: 0 };
  for (let i = 0; i < 15; i++) counts[colorOf(i)]++;
  assert.deepStrictEqual(counts, { red: 7, black: 7, green: 1 });
});

test('crash RTP is about 94%', () => {
  let ret = 0; const N = 200000;
  for (let i = 0; i < N; i++) if (crashPoint(Math.random()) >= 2) ret += 2;
  assert.ok(Math.abs(ret / N - 0.94) < 0.015, `rtp ${ret / N}`);
});

test('crash timing: the multiplier reaches m exactly at msToReach(m)', () => {
  for (const m of [1.01, 1.5, 2, 9.99, 100, 1000]) {
    assert.ok(multiplierAt(msToReach(m)) >= m, `at ${m}`);
    assert.ok(multiplierAt(msToReach(m) - 1) < m, `before ${m}`);
  }
});

test('shared crash: betting window, cash-outs, auto cash-outs, crash, next round', () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const config = require('../src/config');
  const { openDb } = require('../src/db');
  const ledger = require('../src/ledger');
  const { createCrash, roundPoint } = require('../src/games/crash');
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'crash-')), 'c.db'));
  const mk = (email) => Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, balance)
    VALUES (?, 'x', 'Bo', 'Lund', '1990-01-01', 'a', 'b', 'c', 'DK', 100000)`).run(email).lastInsertRowid);
  const a = mk('a@x'), b = mk('b@x'), c = mk('c@x');
  let t = 5_000_000;
  const C = createCrash(db, { now: () => t });
  const cfg = config.crash;
  C.tick();
  let st = C.state(a);
  assert.strictEqual(st.round.phase, 'betting');
  assert.strictEqual(st.round.crashPoint, undefined);
  assert.strictEqual(st.round.serverSeed, undefined);
  // Make this round crash at exactly 3.00x.
  const id = st.round.id;
  let seed = null;
  for (let i = 0; !seed; i++) if (roundPoint(`s${i}`, id) === 3) seed = `s${i}`;
  db.prepare('UPDATE crash_rounds SET server_seed = ?, server_seed_hash = ? WHERE id = ?').run(seed, require('../src/fair').sha256(seed), id);

  C.placeBet(a, { amount: 1 });                     // cashes out by hand at ~2x
  C.placeBet(b, { amount: 2, autoCashout: 2.5 });   // auto at 2.5x: wins
  C.placeBet(c, { amount: 1, autoCashout: 3.01 });  // auto above the crash point: loses
  assert.throws(() => C.placeBet(a, { amount: 1 }), /already/);
  assert.throws(() => C.cashout(a), /not started/);
  st = C.state(c);
  assert.strictEqual(st.bets.length, 3);
  assert.strictEqual(st.me.autoCashout, 3.01);
  assert.ok(st.bets.filter((x) => !x.mine).every((x) => x.autoCashout === undefined), 'others\' targets stay private');

  t += cfg.bettingSeconds * 1000; C.tick();
  assert.strictEqual(C.state().round.phase, 'running');
  assert.throws(() => C.placeBet(a, { amount: 1 }), /closed/);
  t += msToReach(2); C.tick();
  st = C.cashout(a);
  assert.strictEqual(st.me.cashedOutAt, 2);
  assert.strictEqual(st.me.payout, 200);
  assert.strictEqual(st.round.crashPoint, undefined, 'crash point hidden while running');
  assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM bets WHERE game = 'crash'").get().n, 0, 'bet history is written at the crash, so it cannot leak the point');
  assert.strictEqual(ledger.balance(db, a), 100000 - 100 + 200, 'the win is credited at the cash-out');
  assert.throws(() => C.cashout(a), /Already/);

  t = C.state().round.startedAt + msToReach(2.5); C.tick();
  assert.strictEqual(C.state(b).me.payout, 500);

  t = C.state().round.startedAt + msToReach(3) - 1; C.tick();
  assert.strictEqual(C.state().round.phase, 'running');
  t += 1; C.tick();
  // The crash opens the next round's betting window at once; the crashed round shows as lastCrash.
  const crashedAt = t;
  st = C.state(c);
  assert.strictEqual(st.round.phase, 'betting');
  assert.notStrictEqual(st.round.id, id);
  assert.strictEqual(st.round.bettingEndsAt, crashedAt + cfg.bettingSeconds * 1000);
  assert.strictEqual(st.lastCrash.id, id);
  assert.strictEqual(st.lastCrash.crashPoint, 3);
  assert.strictEqual(st.lastCrash.crashedAt, crashedAt);
  assert.strictEqual(st.lastCrash.serverSeed, seed);
  assert.deepStrictEqual(st.lastCrash.me, { amount: 100, cashedOutAt: null, payout: 0, autoCashout: 3.01 });
  assert.strictEqual(C.state().lastCrash.me, null, 'no user, no personal result');
  assert.strictEqual(st.me, null);
  assert.throws(() => C.cashout(c), /not started/);
  assert.strictEqual(JSON.parse(db.prepare("SELECT result FROM bets WHERE user_id = ? AND game = 'crash'").get(a).result).crashPoint, 3);
  assert.strictEqual(ledger.balance(db, a), 100000 - 100 + 200);
  assert.strictEqual(ledger.balance(db, b), 100000 - 200 + 500);
  assert.strictEqual(ledger.balance(db, c), 100000 - 100);
  for (const u of [a, b, c]) assert.strictEqual(100000 + db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(u).s, ledger.balance(db, u));
  C.placeBet(a, { amount: 1 }); // bets are open on the crashed screen
  t = st.round.bettingEndsAt; C.tick();
  assert.strictEqual(C.state().round.phase, 'running');
  assert.strictEqual(st.history[0].crashPoint, 3);
});

test('baccarat naturals stop drawing', () => {
  // player 9 + K (natural 9), banker 2 + 3
  const f = (rank) => (rank - 1) / 52 + 0.001;
  const r = deal([f(9), f(13), f(2), f(3), f(5), f(5)]);
  assert.strictEqual(r.player.length, 2); assert.strictEqual(r.banker.length, 2);
  assert.strictEqual(r.winner, 'player');
});

test('blackjack soft aces', () => {
  assert.strictEqual(score([{ rank: 'A' }, { rank: 'K' }]).total, 21);
  assert.strictEqual(score([{ rank: 'A' }, { rank: 'A' }, { rank: '9' }]).total, 21);
  assert.strictEqual(score([{ rank: 'K' }, { rank: 'Q' }, { rank: '5' }]).total, 25);
});

test('TOTP matches RFC 6238 vector', () => {
  assert.strictEqual(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');
});

test('NOWPayments IPN signature: sorted JSON, HMAC-SHA512', () => {
  const np = new NowPaymentsProvider({ apiKey: 'k', ipnSecret: 'secret', baseUrl: 'x' });
  const body = { payment_status: 'finished', payment_id: 5, order_id: '7', price_amount: 50, pay_amount: 0.001, actually_paid: 0.001, pay_currency: 'btc' };
  const sig = crypto.createHmac('sha512', 'secret').update(JSON.stringify(sortDeep(body))).digest('hex');
  const ev = np.parseDepositWebhook(JSON.stringify(body), { 'x-nowpayments-sig': sig });
  assert.deepStrictEqual(ev, { providerId: '5', orderId: '7', status: 'finished', usdPaid: 50, priceCoins: 60000, currency: 'BTC', parentId: '5', cryptoPaid: '0.001', usdAtFiat: null, txHash: null, confirmations: null });
  // A re-deposit to a permanent address names the first payment on it
  const re = { ...body, payment_id: 9, parent_payment_id: 5, actually_paid_at_fiat: 48.5, payin_hash: 'abc' };
  const sig3 = crypto.createHmac('sha512', 'secret').update(JSON.stringify(sortDeep(re))).digest('hex');
  const rev = np.parseDepositWebhook(JSON.stringify(re), { 'x-nowpayments-sig': sig3 });
  assert.deepStrictEqual([rev.providerId, rev.parentId, rev.usdAtFiat, rev.txHash], ['9', '5', 48.5, 'abc']);
  assert.throws(() => np.parseDepositWebhook(JSON.stringify(body), { 'x-nowpayments-sig': 'bad' }));
  // underpayment credits proportionally
  const under = { ...body, actually_paid: 0.0005 };
  const sig2 = crypto.createHmac('sha512', 'secret').update(JSON.stringify(sortDeep(under))).digest('hex');
  assert.strictEqual(np.parseDepositWebhook(JSON.stringify(under), { 'x-nowpayments-sig': sig2 }).usdPaid, 25);
});

test('KYC file sniffing ignores the claimed type', () => {
  assert.strictEqual(sniff(Buffer.from('%PDF-1.7 ...')), 'application/pdf');
  assert.strictEqual(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0])), 'image/jpeg');
  assert.strictEqual(sniff(Buffer.from('<html><script>')), null);
});

test('shared roulette: rounds, payouts, jackpot on green streak', () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const config = require('../src/config');
  const { openDb } = require('../src/db');
  const ledger = require('../src/ledger');
  const { createRoulette, rollRound } = require('../src/games/roulette');
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'roul-')), 'r.db'));
  const mk = (email) => Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, balance)
    VALUES (?, 'x', 'Bo', 'Lund', '1990-01-01', 'a', 'b', 'c', 'DK', 100000)`).run(email).lastInsertRowid);
  const a = mk('a@x'), b = mk('b@x');
  let t = 1_000_000;
  const R = createRoulette(db, { now: () => t });
  const cfg = config.roulette;
  const step = () => { t += (cfg.bettingSeconds + cfg.closingSeconds) * 1000; R.tick(); t += cfg.spinSeconds * 1000; R.tick(); };
  R.tick();
  assert.strictEqual(R.state().round.phase, 'betting');

  // Force three greens in a row by rewriting the upcoming rounds' seeds.
  const greenSeed = () => { for (let i = 0; ; i++) { const s = `g${i}`; const id = R.state().round.id; if (rollRound(s, id) === 0) return s; } };
  const setSeed = (s) => db.prepare('UPDATE roulette_rounds SET server_seed = ? WHERE id = ?').run(s, R.state().round.id);
  setSeed(greenSeed()); step();
  setSeed(greenSeed()); step();
  assert.strictEqual(R.state().jackpot.streak, 2);
  const pool = R.state().jackpot.amount;
  R.placeBet(a, { color: 'green', amount: 3 });
  R.placeBet(b, { color: 'green', amount: 1 });
  R.placeBet(a, { color: 'red', amount: 1 });
  R.placeBet(a, { color: 'green', amount: 0 + 1 }); // stacks onto the same green bet
  assert.throws(() => R.placeBet(a, { color: 'blue', amount: 1 }));
  const contrib = (cents) => Math.floor(cents * cfg.jackpot.contributionPercent / 100); // per bet
  const total = pool + contrib(300) + 3 * contrib(100) + cfg.jackpot.dripPerRound;
  setSeed(greenSeed());
  t += cfg.bettingSeconds * 1000; R.tick();
  // Bets closing: no more bets, and the result isn't decided or shown yet.
  assert.strictEqual(R.state(a).round.phase, 'closing');
  assert.strictEqual(R.state(a).round.color, undefined);
  assert.throws(() => R.placeBet(a, { color: 'red', amount: 1 }), /closed/);
  t += cfg.closingSeconds * 1000; R.tick();
  const st = R.state(a);
  assert.strictEqual(st.round.color, 'green');
  const mineGreen = st.bets.green.find((x) => x.mine);
  assert.strictEqual(mineGreen.amount, 400);
  assert.strictEqual(mineGreen.payout, 400 * cfg.payout.green);
  assert.strictEqual(mineGreen.jackpot, Math.floor(total * 4 / 5));
  assert.strictEqual(st.jackpot.streak, 0);
  assert.strictEqual(st.jackpot.amount, cfg.jackpot.seed);
  assert.strictEqual(ledger.balance(db, a), 100000 - 500 + 400 * cfg.payout.green + Math.floor(total * 4 / 5));
  const sum = db.prepare('SELECT SUM(amount) AS s FROM transactions WHERE user_id = ?').get(a).s;
  assert.strictEqual(100000 + sum, ledger.balance(db, a));
  t += cfg.spinSeconds * 1000; R.tick();
  assert.strictEqual(R.state().round.phase, 'betting');
});

test('roulette jackpot stops growing at maxPool', () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const config = require('../src/config');
  const { openDb } = require('../src/db');
  const { createRoulette } = require('../src/games/roulette');
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'roulcap-')), 'r.db'));
  const u = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country)
    VALUES ('cap@x', 'x', 'Bo', 'Lund', '1990-01-01', 'a', 'b', 'c', 'DK')`).run().lastInsertRowid);
  const { tx } = require('../src/db');
  const ledger = require('../src/ledger');
  tx(db, () => ledger.post(db, u, 'admin_adjustment', 10_000_000_00, 'test'));
  let t = 1_000_000;
  const R = createRoulette(db, { now: () => t });
  const cfg = config.roulette;
  R.tick();
  const cap = cfg.jackpot.maxPool;
  assert.ok(cap > cfg.jackpot.seed);
  db.prepare('UPDATE roulette_jackpot SET amount = ? WHERE id = 1').run(cap - 10);
  R.placeBet(u, { color: 'red', amount: 100_000 }); // 0.5% of 100,000 Coins = 500 Coins, but only 0.10 fits
  assert.strictEqual(R.state().jackpot.amount, cap);
  t += (cfg.bettingSeconds + cfg.closingSeconds) * 1000; R.tick(); // drip is capped too (unless the jackpot was won)
  const after = db.prepare('SELECT amount FROM roulette_jackpot WHERE id = 1').get().amount;
  assert.ok(after === cap || after === cfg.jackpot.seed, String(after));
});

test('dice returns 94% on every target', () => {
  for (const [dir, t] of [['under', 50], ['over', 49.99], ['under', 2], ['over', 97], ['under', 93], ['over', 6.99], ['under', 0.01]]) {
    const { multiplier, target } = dice.odds(dir, t);
    let wins = 0; // enumerate all 10,000 rolls
    for (let i = 0; i < 10000; i++) { const r = i / 100; if (dir === 'under' ? r < target : r > target) wins++; }
    const rtp = (wins / 10000) * multiplier;
    assert.ok(rtp <= 0.94 + 1e-9 && rtp > 0.939, `${dir} ${t}: rtp ${rtp}`);
  }
  assert.strictEqual(dice.rollFromFloat(0.99999999), 99.99);
  // Lowest multiplier allowed is still above 1x, and anything safer is rejected.
  assert.ok(dice.odds('under', 93).multiplier > 1);
  assert.throws(() => dice.odds('under', 93.01));
  assert.throws(() => dice.odds('over', 6.98));
  assert.throws(() => dice.odds('under', 99));
});

test('plinko tables are symmetric and each returns ~94%', () => {
  const C = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return r; };
  const all = plinko.boards();
  const boards = [all.extreme.multipliers];
  for (const r of Object.values(all.normal)) boards.push(...Object.values(r));
  for (const m of boards) {
    const n = m.length - 1;
    assert.deepStrictEqual(m, [...m].reverse());
    const rtp = m.reduce((s, x, k) => s + (C(n, k) / 2 ** n) * x, 0);
    assert.ok(rtp > 0.937 && rtp < 0.943, `rows ${n}: rtp ${rtp}`);
  }
  assert.strictEqual(all.extreme.multipliers[0], 10000);
  assert.deepStrictEqual(plinko.drop([0.1, 0.9, 0.5, 0.49]), { path: [0, 1, 1, 0], slot: 2 });
});

test('baccarat side bets settle', () => {
  const c = (rank, suit = '♠') => ({ rank, suit });
  // Player 8♠ 8♠ (perfect pair, total 6), banker K♥ 5♦ (5), no third cards drawn here.
  const r = { player: [c('8'), c('8')], banker: [c('K', '♥'), c('5', '♦')], playerTotal: 6, bankerTotal: 5, winner: 'player' };
  const m = multipliers(r);
  assert.strictEqual(m.player, 2); assert.strictEqual(m.banker, 0); assert.strictEqual(m.tie, 0);
  assert.strictEqual(m.playerPair, 12); assert.strictEqual(m.bankerPair, 0);
  assert.strictEqual(m.eitherPair, 6); assert.strictEqual(m.perfectPair, 23);
  assert.strictEqual(m.playerBonus, 0); // won by 1 point
  // Both hands perfect pairs, banker natural 8 beats player 6.
  const both = { player: [c('3'), c('3')], banker: [c('4', '♥'), c('4', '♥')], playerTotal: 6, bankerTotal: 8, winner: 'banker' };
  const mb = multipliers(both);
  assert.strictEqual(mb.perfectPair, 151); assert.strictEqual(mb.bankerBonus, 2); assert.strictEqual(mb.playerBonus, 0);
  // Non-natural win by 9: 3-card 9 vs 0.
  const big = { player: [c('2'), c('3'), c('4')], banker: [c('K'), c('Q'), c('J')], playerTotal: 9, bankerTotal: 0, winner: 'player' };
  assert.strictEqual(multipliers(big).playerBonus, 31);
  // Tie pushes Player/Banker, natural tie pushes the bonus.
  const tie = { player: [c('9'), c('K')], banker: [c('4'), c('5')], playerTotal: 9, bankerTotal: 9, winner: 'tie' };
  const mt = multipliers(tie);
  assert.strictEqual(mt.player, 1); assert.strictEqual(mt.tie, 9); assert.strictEqual(mt.playerBonus, 1); assert.strictEqual(mt.bankerBonus, 1);
  const s = settle(r, { player: 100, playerPair: 50, perfectPair: 10 });
  assert.strictEqual(s.payout, 200 + 600 + 230);
});

test('baccarat bet parsing', () => {
  assert.deepStrictEqual(parseBets({ side: 'tie', amount: 1 }), { bets: { tie: 100 }, stake: 100 });
  assert.deepStrictEqual(parseBets({ bets: { banker: 2, eitherPair: 1.5, playerPair: 0 } }), { bets: { banker: 200, eitherPair: 150 }, stake: 350 });
  assert.throws(() => parseBets({ bets: { banker: 2, eitherPair: 0.5 } })); // under the 1 Coin minimum
  assert.throws(() => parseBets({ bets: { player: 1, banker: 1 } }));
  assert.throws(() => parseBets({ bets: { dragon: 1 } }));
  assert.throws(() => parseBets({ bets: {} }));
});

test('blackjack side bets: Perfect Pairs and 21+3', () => {
  const { perfectPairs, twentyOnePlus3 } = require('../src/games/blackjack');
  const c = (rank, suit) => ({ rank, suit });
  assert.strictEqual(perfectPairs([c('8', '♠'), c('8', '♠')]), 'perfect');
  assert.strictEqual(perfectPairs([c('8', '♥'), c('8', '♦')]), 'coloured');
  assert.strictEqual(perfectPairs([c('8', '♥'), c('8', '♣')]), 'mixed');
  assert.strictEqual(perfectPairs([c('K', '♥'), c('Q', '♥')]), null);
  assert.strictEqual(twentyOnePlus3([c('7', '♦'), c('7', '♦'), c('7', '♦')]), 'suitedTrips');
  assert.strictEqual(twentyOnePlus3([c('9', '♣'), c('J', '♣'), c('10', '♣')]), 'straightFlush');
  assert.strictEqual(twentyOnePlus3([c('7', '♦'), c('7', '♠'), c('7', '♦')]), 'threeOfAKind');
  assert.strictEqual(twentyOnePlus3([c('Q', '♦'), c('A', '♠'), c('K', '♥')]), 'straight');
  assert.strictEqual(twentyOnePlus3([c('A', '♦'), c('2', '♠'), c('3', '♥')]), 'straight');
  assert.strictEqual(twentyOnePlus3([c('K', '♦'), c('A', '♠'), c('2', '♥')]), null);
  assert.strictEqual(twentyOnePlus3([c('2', '♥'), c('9', '♥'), c('K', '♥')]), 'flush');
  assert.strictEqual(twentyOnePlus3([c('2', '♥'), c('9', '♠'), c('K', '♥')]), null);
});

test('every bet keeps a house edge of about 6% or more', () => {
  const { report } = require('../scripts/house-edge');
  const rows = report();
  // Blackjack's main bet and baccarat's Player and Banker bets keep standard even-money payouts on purpose.
  for (const r of rows.filter((x) => !(x.game === 'blackjack' && x.bet.startsWith('main bet')) && !(x.game === 'baccarat' && ['player', 'banker'].includes(x.bet)))) assert.ok(r.edge > 0.055 && r.edge < 0.15, `${r.game} ${r.bet}: ${(r.edge * 100).toFixed(2)}%`);
  const edge = (game, bet) => rows.find((r) => r.game === game && r.bet === bet).edge;
  assert.ok(edge('blackjack', 'main bet, perfect strategy') > 0.004);
  assert.ok(Math.abs(edge('baccarat', 'player') - 0.0124) < 0.001);
  // Rakeback and referral commission must never pay out more than the cheapest bet's edge.
  assert.ok(require('../src/config').rakeback.edge.baccarat <= Math.min(edge('baccarat', 'player'), edge('baccarat', 'banker')));
  assert.ok(Math.abs(edge('baccarat', 'banker') - 0.0106) < 0.001);
  assert.ok(Math.abs(edge('crash', 'any cash-out') - 0.06) < 1e-9);
});

test('house edge math matches known results for standard rules', () => {
  const { blackjackEdge, baccaratEdges } = require('../scripts/house-edge');
  // Infinite deck, S17, 3:2, DAS, one split: about 0.5-0.6% in the published tables.
  const bj = blackjackEdge({ winPays: 2, blackjackPays: 2.5, dealerHitsSoft17: false });
  assert.ok(bj > 0.004 && bj < 0.007, String(bj));
  // Punto banco: Player ~1.24%, Banker ~1.06%, Tie 8:1 ~14.4% (8 decks); infinite deck is within a few hundredths.
  const b = baccaratEdges({ payout: { player: 2, banker: 1.95, tie: 9 } });
  assert.ok(Math.abs(b.player - 0.0124) < 0.0005 && Math.abs(b.banker - 0.0106) < 0.0005 && Math.abs(b.tie - 0.1436) < 0.005);
});

test('no maximum bet: big stakes parse, only absurd amounts and bad input are refused', () => {
  const { parseAmount } = require('../src/games/common');
  assert.strictEqual(parseAmount('250000'), 25_000_000);
  assert.strictEqual(parseAmount(1_000_000.5), 100_000_050);
  assert.strictEqual(parseAmount('99999999.99'), 9_999_999_999);
  assert.throws(() => parseAmount('100000000'), /Enter a bet amount/);
  assert.throws(() => parseAmount(1e12), /too large/);
  assert.throws(() => parseAmount(-5), /Minimum bet/);
  assert.throws(() => parseAmount('0.05'), /Minimum bet/);
  assert.throws(() => parseAmount(Infinity), /Enter a bet amount/);
  // Biggest stake x biggest multiplier still fits in a safe integer.
  assert.ok(Number.isSafeInteger(9_999_999_999 * 100_000));
  assert.ok(parseBets({ bets: { player: '50000', tie: '50000' } }).stake === 10_000_000);
});

test('roulette bonus round: seeded trigger, secret until betting closes, admin trigger, payouts, spin counter', () => {
  const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
  const config = require('../src/config');
  const { openDb } = require('../src/db');
  const ledger = require('../src/ledger');
  const rl = require('../src/games/roulette');
  const bc = config.roulette.bonus;
  // Trigger rate from the seed is about bc.chance.
  let hits = 0;
  for (let i = 0; i < 30000; i++) if (rl.bonusFromSeed(`s${i}`, i)) hits++;
  assert.ok(Math.abs(hits / 30000 - bc.chance) < 0.003, `trigger rate ${hits / 30000}`);

  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'roulb-')), 'r.db'));
  const a = Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, balance)
    VALUES ('a@x', 'x', 'Bo', 'Lund', '1990-01-01', 'a', 'b', 'c', 'DK', 100000)`).run().lastInsertRowid);
  let t = 1_000_000;
  const R = rl.createRoulette(db, { now: () => t });
  const cfg = config.roulette;
  const step = () => { t += (cfg.bettingSeconds + cfg.closingSeconds) * 1000; R.tick(); t += cfg.spinSeconds * 1000; R.tick(); };
  const dbBonus = () => db.prepare('SELECT bonus FROM roulette_rounds WHERE id = ?').get(R.state().round.id).bonus;
  R.tick();
  while (dbBonus()) step();
  // The admin flag isn't in the public state; it applies to the next round.
  R.triggerBonus();
  assert.strictEqual(R.adminState().pending, true);
  assert.strictEqual('bonusPending' in R.state(), false);
  step();
  while (dbBonus() === 'seed') step();
  const id = R.state().round.id;
  assert.strictEqual(dbBonus(), 'admin');
  assert.strictEqual(R.adminState().pending, false);
  // Secret while betting: players see a normal round.
  assert.strictEqual(R.state().round.phase, 'betting');
  assert.strictEqual(R.state().round.bonus, null);
  assert.deepStrictEqual(R.state().round.payout, cfg.payout);
  const seedFor = (want) => { for (let i = 0; ; i++) { const s = `b${i}`; if (rl.colorOf(rl.rollRound(s, id)) === want) return s; } };
  db.prepare('UPDATE roulette_rounds SET server_seed = ? WHERE id = ?').run(seedFor('green'), id);
  const before = ledger.balance(db, a);
  R.placeBet(a, { color: 'red', amount: 1 });
  R.placeBet(a, { color: 'green', amount: 1 });
  // Shown once betting closes.
  t += cfg.bettingSeconds * 1000; R.tick();
  assert.strictEqual(R.state().round.phase, 'closing');
  assert.strictEqual(R.state().round.bonus, 'admin');
  assert.deepStrictEqual(R.state().round.payout, bc.payout);
  t += cfg.closingSeconds * 1000; R.tick();
  const st = R.state(a);
  assert.strictEqual(st.round.color, 'green');
  assert.strictEqual(st.bets.green[0].payout, 100 * bc.payout.green);
  assert.strictEqual(st.bets.red[0].payout, 0);
  assert.strictEqual(ledger.balance(db, a), before - 200 + 100 * bc.payout.green);
  const bet = db.prepare("SELECT result FROM bets WHERE user_id = ? AND game = 'roulette' ORDER BY id DESC LIMIT 1").get(a);
  assert.strictEqual(JSON.parse(bet.result).bonus, 'admin');
  t += cfg.spinSeconds * 1000; R.tick();
  assert.strictEqual(R.state().lastBonusRound, id);
  assert.strictEqual(R.state().spinsSinceBonus, 0);
  step();
  assert.strictEqual(R.state().spinsSinceBonus, 1);
  assert.strictEqual(R.state().history.find((h) => h.id === id).bonus, 'admin');
  // Red pays the bonus 4x too.
  R.triggerBonus(); step();
  while (dbBonus() === 'seed') step();
  const id2 = R.state().round.id;
  const red = (() => { for (let i = 0; ; i++) { const s = `r${i}`; if (rl.colorOf(rl.rollRound(s, id2)) === 'red') return s; } })();
  db.prepare('UPDATE roulette_rounds SET server_seed = ? WHERE id = ?').run(red, id2);
  R.placeBet(a, { color: 'red', amount: 2 });
  t += (cfg.bettingSeconds + cfg.closingSeconds) * 1000; R.tick();
  assert.strictEqual(R.state(a).bets.red[0].payout, 200 * bc.payout.red);
});
