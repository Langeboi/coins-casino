// Load test: a burst of betting bots against a running server, with a report at the end.
// Run it on the machine the site runs on, from the app folder (it reads the same database):
//
//   npm run stress                                  # 150 bots, 10-50 Coins a bet, 2 minutes, fast pace
//   npm run stress -- --bots 300 --duration 600 --pace 200-1000
//   npm run stress -- --cleanup                     # take the Coins back from every bot account
//
// Options: --bots N, --duration seconds (0 = until Ctrl+C), --min / --max Coins a bet, --pace ms "min-max"
// between one bot's bets, --url (default http://127.0.0.1:$PORT), --games roulette,dice,..., --out report.json.
// Ctrl+C stops cleanly and still prints the report. Play mode only. These bots (stress-01..) are separate from
// the ones the server runs itself (bot-01..), and like them are left out of stats, races and the house result.
const fs = require('node:fs');
const config = require('../src/config');
const { openDb } = require('../src/db');
const bots = require('../src/bots');

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => {
  if (x.startsWith('--')) a.push([x.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
  return a;
}, []));
const url = String(args.url || `http://127.0.0.1:${config.PORT}`).replace(/\/$/, '');
const db = openDb(config.DB_PATH);

if (args.cleanup) {
  console.log(`Retired ${bots.retireBots(db)} bot accounts (Coins taken back, sessions ended).`);
  process.exit(0);
}

async function main() {
  const cfg = await fetch(`${url}/api/config`).then((r) => r.json()).catch(() => null);
  if (!cfg) throw new Error(`No server answering at ${url}. Start it first (pm2 restart coins), or pass --url.`);
  if (cfg.mode !== 'play') throw new Error(`The server at ${url} is in ${cfg.mode} mode. Bots only run in play mode.`);

  const [lo, hi] = String(args.pace || '300-1500').split('-').map(Number);
  const games = args.games ? String(args.games).split(',') : bots.GAMES;
  for (const g of games) if (!bots.GAMES.includes(g)) throw new Error(`Unknown game ${g}. Games: ${bots.GAMES.join(', ')}`);
  const duration = Number(args.duration ?? 120);
  const since = db.prepare("SELECT datetime('now') AS t").get().t;
  const fleet = bots.createFleet({
    db, baseUrl: url, prefix: 'stress', count: Number(args.bots || 150), minBet: Number(args.min || 10), maxBet: Number(args.max || 50),
    pace: [lo, hi || lo], games, log: (m) => console.warn(`  ! ${m}`),
  });
  fleet.start();
  // Check the sessions made in our database work on that server (catches a different DB_PATH or folder).
  const me = await fetch(`${url}/api/me`, { headers: { cookie: `sid=${fleet.bots[0].token}` } });
  if (!me.ok) { await fleet.stop(); throw new Error(`The server at ${url} doesn't know the bots made in ${config.DB_PATH}. Run this from the app folder, with the same DB_PATH as the server.`); }

  console.log(`${fleet.bots.length} bots betting on ${games.length} games at ${url} ${duration ? `for ${duration}s` : 'until Ctrl+C'}...`);
  let stopping = false;
  const done = new Promise((resolve) => {
    process.once('SIGINT', resolve);
    if (duration) setTimeout(resolve, duration * 1000);
  });
  const tick = setInterval(() => {
    const r = fleet.report();
    console.log(`  ${r.seconds}s  ${r.bets} bets (${r.betsPerSecond}/s)  skipped ${r.skipped}  rate-limited ${r.rateLimited}  errors ${r.errors}`);
  }, 10_000);
  await done;
  stopping = true;
  clearInterval(tick);
  console.log('Stopping, letting rounds in progress finish...');
  await fleet.stop();
  await new Promise((r) => setTimeout(r, Number(args.settle ?? 25) * 1000)); // shared rounds (crash, roulette, jackpot) settle
  const report = { ...fleet.report(), consistency: bots.checkConsistency(db, since, fleet.bots.map((b) => b.id)) };
  print(report);
  if (args.out) fs.writeFileSync(String(args.out), JSON.stringify(report, null, 2));
  return stopping;
}

function print(r) {
  const c = r.consistency;
  console.log(`\n=== Stress report: ${r.bots} bots, ${r.seconds}s ===`);
  console.log(`Bets: ${r.bets} (${r.betsPerSecond}/s)   skipped (round closed etc.): ${r.skipped}   rate-limited: ${r.rateLimited}   errors: ${r.errors}`);
  console.log('\nPer game:');
  for (const [g, s] of Object.entries(r.byGame).sort()) console.log(`  ${g.padEnd(10)} ${String(s.bets).padStart(7)} bets  ${String(s.skipped).padStart(5)} skipped  ${String(s.errors).padStart(5)} errors`);
  console.log('\nLatency (ms):');
  for (const l of r.latency) console.log(`  ${l.route.padEnd(42)} n=${String(l.n).padStart(6)}  p50 ${String(l.p50).padStart(7)}  p95 ${String(l.p95).padStart(7)}  p99 ${String(l.p99).padStart(7)}  max ${String(l.max).padStart(7)}`);
  if (r.errors) { console.log('\nErrors:'); for (const [k, n] of Object.entries(r.errorSamples)) console.log(`  ${n} x ${k}`); }
  console.log('\nMoney checks:');
  console.log(`  every balance = sum of its ledger: ${c.ledgerMatchesBalances ? 'OK' : `FAILED (${c.mismatches} accounts)`}`);
  console.log(`  no negative balances:              ${c.negativeBalances ? `FAILED (${c.negativeBalances})` : 'OK'}`);
  console.log(`  bots' ledger = their bets' result: ${c.ledgerMatchesBets ? 'OK' : `OFF by ${(c.botLedgerNet - c.botBetsNet) / 100} Coins`} (${c.settledBets} settled bets, net ${c.botBetsNet / 100} Coins${c.openRounds ? `, ${c.openRounds} rounds still open` : ''})`);
  const ok = !r.errors && c.ledgerMatchesBalances && !c.negativeBalances && c.ledgerMatchesBets;
  console.log(`\n${ok ? 'PASS' : 'PROBLEMS FOUND (see above)'}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => { console.error(e.message); process.exit(1); });
