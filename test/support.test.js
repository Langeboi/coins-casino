const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'casino-support-'));
process.env.KYC_STORAGE_DIR = path.join(tmp, 'kyc');
const { openDb, tx } = require('../src/db');
const { createApp } = require('../src/app');
const { MockPaymentProvider } = require('../src/providers/payments');
const { totp } = require('../src/providers/totp');
const fair = require('../src/fair');
const config = require('../src/config');
const ledger = require('../src/ledger');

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
  return async (p, { method = 'GET', body } = {}) => {
    const headers = { cookie };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}
const person = (email) => ({ firstName: 'Ann', lastName: 'Test', email, password: 'longpassword', dateOfBirth: '1990-05-01', addressLine1: 'Street 1', city: 'Copenhagen', postalCode: '2100', country: 'DK', acceptTerms: true, welcomeBonus: false });
async function player(email, coins = 1000) {
  const c = client();
  const s = await c('/api/signup', { method: 'POST', body: person(email) });
  assert.strictEqual(s.status, 200, JSON.stringify(s.data));
  tx(db, () => ledger.post(db, s.data.id, 'admin_adjustment', coins * 100, 'test'));
  return { c, id: s.data.id };
}

test('bet history: filters, paging, stats and fairness info', async () => {
  const { c } = await player('hist@x.dk');
  for (let i = 0; i < 6; i++) assert.strictEqual((await c('/api/games/dice', { method: 'POST', body: { amount: '1', direction: 'under', target: 50 } })).status, 200);
  await c('/api/games/plinko', { method: 'POST', body: { amount: '2', risk: 'easy', rows: 8 } });

  const all = await c('/api/bets/history?pageSize=5');
  assert.strictEqual(all.status, 200);
  assert.strictEqual(all.data.total, 7);
  assert.strictEqual(all.data.bets.length, 5);
  assert.strictEqual(all.data.pages, 2);
  const page2 = await c('/api/bets/history?pageSize=5&page=2');
  assert.strictEqual(page2.data.bets.length, 2);

  const dice = await c('/api/bets/history?game=dice');
  assert.strictEqual(dice.data.total, 6);
  const wins = await c('/api/bets/history?game=dice&outcome=win');
  const losses = await c('/api/bets/history?game=dice&outcome=loss');
  assert.strictEqual(wins.data.total + losses.data.total, 6);
  assert.ok(wins.data.bets.every((b) => b.profit > 0));
  assert.strictEqual((await c('/api/bets/history?from=2999-01-01')).data.total, 0);
  assert.strictEqual((await c('/api/bets/history?from=yesterday')).status, 400);
  assert.strictEqual((await c('/api/bets/history?game=x%27%20OR%201')).status, 400);

  // Unrotated seed: hash only, no server seed.
  const b = dice.data.bets[0];
  assert.strictEqual(b.fair.kind, 'player');
  assert.strictEqual(b.fair.revealed, false);
  assert.strictEqual(b.fair.serverSeed, null);
  const st = await c('/api/bets/stats');
  assert.strictEqual(st.data.totals.bets, 7);
  assert.strictEqual(st.data.totals.wagered, 800);
  assert.strictEqual(st.data.series.length, 1);
  assert.strictEqual(st.data.series[0].cumulative, st.data.totals.net);
  assert.deepStrictEqual(st.data.played.sort(), ['dice', 'plinko']);

  // After rotating, the old server seed shows on the bet and recomputes its roll.
  const rot = await c('/api/fair/rotate', { method: 'POST', body: {} });
  const one = await c(`/api/bets/${b.id}`);
  assert.strictEqual(one.data.fair.revealed, true);
  assert.strictEqual(one.data.fair.serverSeed, rot.data.revealed.serverSeed);
  const f = fair.take(one.data.fair.serverSeed, one.data.fair.clientSeed, one.data.fair.nonce, 1)[0];
  assert.strictEqual(Math.floor(f * 10000) / 100, one.data.result.roll);
  const seeds = await c('/api/fair/seeds');
  assert.strictEqual(seeds.data.previous.length, 1);
  assert.strictEqual(seeds.data.previous[0].bets, 7);
  assert.strictEqual(seeds.data.active.nonce, 0);

  // Somebody else's bet is not visible.
  const other = await player('hist2@x.dk');
  assert.strictEqual((await other.c(`/api/bets/${b.id}`)).status, 404);
  assert.strictEqual((await other.c('/api/bets/history')).data.total, 0);
});

test('support tickets: player and staff conversation', async () => {
  const { c, id } = await player('help@x.dk');
  assert.strictEqual((await c('/api/support/tickets', { method: 'POST', body: { subject: 'Hi', message: 'short' } })).status, 400);
  const t = await c('/api/support/tickets', { method: 'POST', body: { subject: 'Deposit missing', category: 'deposit', message: 'I sent 0.01 BTC an hour ago <script>x</script>' } });
  assert.strictEqual(t.status, 200, JSON.stringify(t.data));
  assert.strictEqual(t.data.status, 'open');
  assert.strictEqual(t.data.messages[0].body, 'I sent 0.01 BTC an hour ago <script>x</script>'); // stored as typed, escaped by the browser

  // Another player can't read or reply.
  const other = await player('help2@x.dk');
  assert.strictEqual((await other.c(`/api/support/tickets/${t.data.id}`)).status, 404);
  assert.strictEqual((await other.c(`/api/support/tickets/${t.data.id}/reply`, { method: 'POST', body: { message: 'hi' } })).status, 404);
  // Players can't reach the admin queue.
  assert.strictEqual((await c('/api/admin/support')).status, 403);

  // Staff: admin with 2FA.
  const admin = client();
  const s = await admin('/api/signup', { method: 'POST', body: person('staff@x.dk') });
  db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(s.data.id);
  const setup = await admin('/api/account/2fa/setup', { method: 'POST' });
  await admin('/api/account/2fa/enable', { method: 'POST', body: { code: totp(setup.data.secret) } });
  const q = await admin('/api/admin/support');
  assert.strictEqual(q.status, 200, JSON.stringify(q.data));
  assert.strictEqual(q.data.waiting, 1);
  assert.strictEqual(q.data.tickets[0].player.id, id);
  assert.strictEqual((await admin('/api/me')).data.adminQueue.support, 1);
  const r = await admin(`/api/admin/support/${t.data.id}/reply`, { method: 'POST', body: { message: 'Found it, credited now.' } });
  assert.strictEqual(r.data.status, 'answered');
  assert.strictEqual((await admin('/api/admin/support')).data.waiting, 0);

  // Player sees the unread reply, opening the ticket clears it.
  assert.strictEqual((await c('/api/me')).data.supportUnread, 1);
  const list = await c('/api/support/tickets');
  assert.strictEqual(list.data[0].unread, 1);
  const open = await c(`/api/support/tickets/${t.data.id}`);
  assert.strictEqual(open.data.messages.length, 2);
  assert.strictEqual(open.data.messages[1].staff, true);
  assert.match(open.data.messages[1].name, /\(support\)$/);
  assert.strictEqual((await c('/api/me')).data.supportUnread, 0);

  // Close, then a reply reopens it.
  assert.strictEqual((await c(`/api/support/tickets/${t.data.id}/close`, { method: 'POST' })).data.status, 'closed');
  assert.strictEqual((await c(`/api/support/tickets/${t.data.id}/reply`, { method: 'POST', body: { message: 'One more thing' } })).data.status, 'open');
  const audit = db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'support_reply'").get().n;
  assert.strictEqual(audit, 1);

  // At most 5 open tickets.
  for (let i = 0; i < 4; i++) assert.strictEqual((await c('/api/support/tickets', { method: 'POST', body: { subject: `Ticket ${i}`, message: 'Something is not right here' } })).status, 200);
  assert.strictEqual((await c('/api/support/tickets', { method: 'POST', body: { subject: 'Too many', message: 'Something is not right here' } })).status, 400);
});

test('browser verifier (public/fairness.js) matches the server', () => {
  const ctx = { TextEncoder, state: { cfg: { crash: config.crash, roulette: config.roulette } }, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'fairness.js'), 'utf8') + '\n;this.api = { fairFloats, sha256Hex, crashFromFloat, fvBacDeal };', ctx);
  const { fairFloats, sha256Hex, crashFromFloat, fvBacDeal } = ctx.api;
  const crash = require('../src/games/crash');
  const baccarat = require('../src/games/baccarat');
  for (let i = 0; i < 25; i++) {
    const ss = fair.sha256(`seed-${i}`).repeat(i % 3 + 1); // includes keys longer than 64 bytes
    const cs = i % 2 ? 'roulette' : `client-${i}`;
    assert.strictEqual(sha256Hex(ss), fair.sha256(ss));
    const browser = Array.from(fairFloats(ss, cs, i * 7, 20).floats);
    assert.deepStrictEqual(browser, fair.take(ss, cs, i * 7, 20));
    assert.strictEqual(crashFromFloat(browser[0]), crash.crashPoint(browser[0]));
    assert.deepStrictEqual(JSON.parse(JSON.stringify(fvBacDeal(browser))), baccarat.deal(browser));
  }
  assert.strictEqual(sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('browser verifier covers every game the same way the server does', () => {
  const mega = require('../src/games/mega');
  const limbo = require('../src/games/limbo');
  const mines = require('../src/games/mines');
  const towers = require('../src/games/towers');
  const coinflip = require('../src/games/coinflip');
  const jackpot = require('../src/games/jackpot');
  const { drawDistinct } = require('../src/games/steps');
  const ctx = { TextEncoder, console, state: { cfg: { crash: config.crash, roulette: config.roulette, limbo: config.limbo, mines: config.mines, towers: config.towers, megaWheel: mega.WHEEL } } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'fairness.js'), 'utf8') + '\n;this.api = { FAIR_GAMES, fairFloats, fvDrawDistinct };', ctx);
  const { FAIR_GAMES, fairFloats, fvDrawDistinct } = ctx.api;
  const strip = (h) => String(h).replace(/<[^>]+>/g, ' ');
  // Every game that writes bets has a verifier entry.
  const games = fs.readdirSync(path.join(__dirname, '..', 'src', 'games')).map((f) => f.replace('.js', '')).filter((g) => !['common', 'steps', 'pvp'].includes(g));
  for (const g of games) assert.ok(FAIR_GAMES[g], `no verifier for ${g}`);
  for (let i = 0; i < 20; i++) {
    const ss = fair.sha256(`s${i}`);
    const f = (cs, nonce, n) => fair.take(ss, cs, nonce, n);
    // Limbo
    assert.match(strip(FAIR_GAMES.limbo.render(f('c', i, 1), { target: '2' }).big), new RegExp(`^${limbo.resultFromFloat(f('c', i, 1)[0]).toFixed(2)}x$`));
    // Mines: same tiles as the server layout
    const m = 1 + (i % 24);
    const layout = drawDistinct(f('c', i, m), config.mines.tiles, m).sort((a, b) => a - b);
    assert.deepStrictEqual(Array.from(fvDrawDistinct(f('c', i, m), config.mines.tiles, m)).sort((a, b) => a - b), layout);
    assert.ok(FAIR_GAMES.mines.render(f('c', i, m), { mines: m }).sub.includes(`Tiles ${layout.join(', ')}`));
    assert.strictEqual(FAIR_GAMES.mines.floats({ mines: String(m) }), mines.floatCount ? mines.floatCount({ mines: m }) : m);
    // Towers: float count per difficulty matches
    for (const d of Object.keys(config.towers.difficulties)) {
      const { tiles, bombs } = config.towers.difficulties[d];
      assert.strictEqual(FAIR_GAMES.towers.floats({ difficulty: d }), config.towers.rows * bombs);
      const fl = f('c', i, config.towers.rows * bombs);
      const html = FAIR_GAMES.towers.render(fl, { difficulty: d }).html;
      const server = Array.from({ length: config.towers.rows }, (_, r) => drawDistinct(fl.slice(r * bombs, (r + 1) * bombs), tiles, bombs));
      assert.strictEqual((html.match(/class="bomb/g) || []).length, server.flat().length);
    }
    // Mega
    assert.ok(FAIR_GAMES.mega.render(f('mega', i, 1)).sub.startsWith(`Segment ${mega.rollRound(ss, i)} `));
    // Coinflip
    assert.ok(strip(FAIR_GAMES.coinflip.render(f('a:house', i, 1)).big).toLowerCase().includes(coinflip.flip(ss, 'a', 'house', i)));
    assert.strictEqual(FAIR_GAMES.coinflip.clientSeed({ creatorSeed: 'a', joinerSeed: 'house' }), 'a:house');
    // Jackpot: winning ticket
    const entries = [{ id: 1, user_id: 1, amount: 500, client_seed: 'x' }, { id: 2, user_id: 2, amount: 1500, client_seed: 'y' }];
    const d = jackpot.draw(ss, i, entries);
    assert.strictEqual(FAIR_GAMES.jackpot.render(fairFloats(ss, d.hash, i, 1).floats, { pot: '20' }).big, `Ticket ${d.ticket.toLocaleString()}`);
  }
});

test('bet history points coinflip and jackpot bets at the right seeds', () => {
  const { fairInfo } = require('../src/history');
  const cf = fairInfo({ game: 'coinflip', result: { game: 7, serverSeed: 'ss', creatorSeed: 'a', joinerSeed: 'house' } });
  assert.deepStrictEqual([cf.kind, cf.clientSeed, cf.nonce], ['round', 'a:house', 7]);
  const jp = fairInfo({ game: 'jackpot', result: { round: 3, serverSeed: 'ss', entriesHash: 'eh' } });
  assert.deepStrictEqual([jp.clientSeed, jp.nonce], ['eh', 3]);
  const mg = fairInfo({ game: 'mega', result: { round: 9, serverSeed: 'ss' } });
  assert.deepStrictEqual([mg.clientSeed, mg.nonce], ['mega', 9]);
});

test('browser verifier: roulette bonus rounds match the server', () => {
  const rl = require('../src/games/roulette');
  const ctx = { TextEncoder, console, state: { cfg: { crash: config.crash, roulette: config.roulette } } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'fairness.js'), 'utf8') + '\n;this.api = { FAIR_GAMES };', ctx);
  const g = ctx.api.FAIR_GAMES.roulette;
  const strip = (h) => String(h).replace(/<[^>]+>/g, ' ');
  let seeded = 0;
  for (let i = 0; i < 3000; i++) {
    const ss = fair.sha256(`rb${i}`);
    const f = fair.take(ss, 'roulette', i, g.floats({}));
    const seedBonus = rl.bonusFromSeed(ss, i);
    if (seedBonus) seeded++;
    for (const src of ['', 'admin']) {
      const out = g.render(f, { bonusSource: src });
      const bonus = seedBonus || src === 'admin';
      const slot = bonus ? rl.rollBonusRound(ss, i) : rl.rollRound(ss, i);
      assert.match(strip(out.big), new RegExp(`^\\s*${slot}\\s`));
      assert.strictEqual(/Bonus round/.test(out.sub), bonus);
    }
  }
  assert.ok(seeded > 5 && seeded < 70);
});
