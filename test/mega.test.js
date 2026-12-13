const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os'), path = require('node:path'), fs = require('node:fs');
const config = require('../src/config');
const fair = require('../src/fair');
const { openDb } = require('../src/db');
const ledger = require('../src/ledger');
const mega = require('../src/games/mega');

test('mega wheel: 54 segments, 50x once, RTP per bet as documented', () => {
  const { WHEEL } = mega;
  assert.strictEqual(WHEEL.length, 54);
  const count = (p) => WHEEL.filter((s) => s === p).length;
  assert.deepStrictEqual([count('1'), count('3'), count('5'), count('50'), count('0')], [25, 13, 8, 1, 7]);
  assert.strictEqual(WHEEL[0], '50');
  const rtp = Object.fromEntries(mega.odds().map((o) => [o.pick, o.rtp]));
  assert.deepStrictEqual(Object.fromEntries(Object.entries(rtp).map(([k, v]) => [k, Math.round(v * 1000) / 1000])), { 1: 0.926, 3: 0.963, 5: 0.889, 50: 0.944 });
  for (const v of Object.values(rtp)) assert.ok(v < 0.97);
  // No two dead segments or 5x segments sit next to each other, and 50x has ordinary neighbours.
  for (let i = 0; i < 54; i++) {
    const a = WHEEL[i], b = WHEEL[(i + 1) % 54];
    assert.ok(!(a === b && (a === '0' || a === '5')), `adjacent ${a} at ${i}`);
  }
  // Result follows the fair.js formula with clientSeed "mega" and nonce = round id.
  const f = fair.take('seed', 'mega', 7, 1)[0];
  assert.strictEqual(mega.rollRound('seed', 7), Math.floor(f * 54));
  // Over many seeds the hit rate matches the counts.
  const hits = { 0: 0, 1: 0, 3: 0, 5: 0, 50: 0 };
  for (let i = 0; i < 32000; i++) hits[mega.pickOf(mega.rollRound(`s${i}`, i))]++;
  assert.ok(Math.abs(hits[1] / 32000 - 25 / 54) < 0.015);
  assert.ok(hits[50] > 480 && hits[50] < 720, `50x hits ${hits[50]}`);
});

test('mega roulette: shared rounds, payouts, closing window, history hides the spinning result', () => {
  const db = openDb(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mega-')), 'm.db'));
  const mk = (email) => Number(db.prepare(`INSERT INTO users (email, password_hash, first_name, last_name, date_of_birth, address_line1, city, postal_code, country, balance)
    VALUES (?, 'x', 'Bo', 'Lund', '1990-01-01', 'a', 'b', 'c', 'DK', 100000)`).run(email).lastInsertRowid);
  const a = mk('a@x'), b = mk('b@x');
  let t = 1_000_000;
  const M = mega.createMega(db, { now: () => t });
  const cfg = config.mega;
  M.tick();
  assert.strictEqual(M.state().round.phase, 'betting');
  const seedFor = (pick) => { const id = M.state().round.id; for (let i = 0; ; i++) if (mega.pickOf(mega.rollRound(`p${i}`, id)) === pick) return `p${i}`; };
  const setSeed = (s) => db.prepare('UPDATE mega_rounds SET server_seed = ? WHERE id = ?').run(s, M.state().round.id);

  M.placeBet(a, { pick: '50', amount: 2 });
  M.placeBet(a, { pick: '50', amount: 1 }); // stacks
  M.placeBet(a, { pick: '1', amount: 1 });
  M.placeBet(b, { pick: '50', amount: 1 });
  assert.throws(() => M.placeBet(a, { pick: '2', amount: 1 }), /Pick/); // 2x was replaced by 3x
  setSeed(seedFor('50'));
  t += cfg.bettingSeconds * 1000; M.tick();
  assert.strictEqual(M.state(a).round.phase, 'closing');
  assert.strictEqual(M.state(a).round.pick, undefined);
  assert.throws(() => M.placeBet(a, { pick: '1', amount: 1 }), /closed/);
  t += cfg.closingSeconds * 1000; M.tick();
  const st = M.state(a);
  assert.strictEqual(st.round.phase, 'spinning');
  assert.strictEqual(st.round.pick, '50');
  assert.strictEqual(st.wheel[st.round.segment], '50');
  assert.strictEqual(st.history.length, 0); // the spinning round isn't in history yet
  const mine = st.bets['50'].find((x) => x.mine);
  assert.strictEqual(mine.amount, 300);
  assert.strictEqual(mine.payout, 300 * 51);
  assert.strictEqual(st.bets['1'][0].payout, 0);
  assert.strictEqual(ledger.balance(db, a), 100000 - 400 + 300 * 51);
  assert.strictEqual(ledger.balance(db, b), 100000 - 100 + 100 * 51);
  const bet = db.prepare("SELECT * FROM bets WHERE user_id = ? AND game = 'mega' ORDER BY id").all(a);
  assert.strictEqual(bet.length, 2);
  assert.strictEqual(JSON.parse(bet[0].result).result, '50');

  t += cfg.spinSeconds * 1000; M.tick();
  const next = M.state(a);
  assert.strictEqual(next.round.phase, 'betting');
  assert.strictEqual(next.history[0].pick, '50');
  assert.strictEqual(next.sinceTop, 0);
  // A dead segment pays nobody.
  M.placeBet(a, { pick: '1', amount: 1 });
  setSeed(seedFor('0'));
  t += (cfg.bettingSeconds + cfg.closingSeconds) * 1000; M.tick();
  assert.strictEqual(M.state(a).bets['1'][0].payout, 0);
  t += cfg.spinSeconds * 1000; M.tick();
  assert.strictEqual(M.state().sinceTop, 1);
});
