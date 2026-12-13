// Prints the house edge of every bet, computed exactly from src/config.js (no simulation).
// Cards come from an infinite deck (each card is an independent 1-in-52 draw), same as the games.
//   node scripts/house-edge.js
const config = require('../src/config');
const { SIDE_BETS } = require('../src/games/blackjack');

// ---------------------------------------------------------------- Blackjack main bet
// Expected return per 1 staked with perfect play (hit / stand / double any two / split a pair once,
// double after split, split aces get one card), dealer peeks for blackjack.
function blackjackEdge({ winPays, blackjackPays, dealerHitsSoft17, split = true }) {
  const P = new Map([[2, 1 / 13], [3, 1 / 13], [4, 1 / 13], [5, 1 / 13], [6, 1 / 13], [7, 1 / 13], [8, 1 / 13], [9, 1 / 13], [10, 4 / 13], [11, 1 / 13]]); // 11 = ace
  const add = (t, soft, c) => {
    if (c === 11) return t + 11 <= 21 ? [t + 11, true] : [t + 1, soft];
    t += c;
    return t > 21 && soft ? [t - 10, false] : [t, soft];
  };
  const start = (c) => (c === 11 ? [11, true] : [c, false]);
  const memo = new Map();
  const cached = (key, fn) => { if (!memo.has(key)) memo.set(key, fn()); return memo.get(key); };
  // Distribution of the dealer's final total (22 = bust).
  const dealer = (t, soft) => cached(`d${t},${soft}`, () => {
    if (t > 21) return new Map([[22, 1]]);
    if (t > 17 || (t === 17 && !(soft && dealerHitsSoft17))) return new Map([[t, 1]]);
    const out = new Map();
    for (const [c, p] of P) for (const [k, v] of dealer(...add(t, soft, c))) out.set(k, (out.get(k) || 0) + p * v);
    return out;
  });
  // Given the up card and no dealer blackjack.
  const dealerFinal = (up) => cached(`f${up}`, () => {
    const out = new Map();
    let tot = 0;
    for (const [c, p] of P) {
      if ((up === 11 && c === 10) || (up === 10 && c === 11)) continue;
      tot += p;
      for (const [k, v] of dealer(...add(...start(up), c))) out.set(k, (out.get(k) || 0) + p * v);
    }
    for (const [k, v] of out) out.set(k, v / tot);
    return out;
  });
  const stand = (t, up) => {
    let e = 0;
    for (const [k, v] of dealerFinal(up)) e += k === 22 || t > k ? v * (winPays - 1) : t < k ? -v : 0;
    return e;
  };
  const best = (t, soft, up, canDouble) => cached(`b${t},${soft},${up},${canDouble}`, () => {
    if (t > 21) return -1;
    let hit = 0, dbl = 0;
    for (const [c, p] of P) {
      const [nt, ns] = add(t, soft, c);
      hit += p * best(nt, ns, up, false);
      dbl += p * (nt > 21 ? -1 : stand(nt, up));
    }
    return Math.max(stand(t, up), hit, canDouble ? 2 * dbl : -Infinity);
  });
  const splitEv = (c1, up) => {
    let e = 0;
    for (const [c, p] of P) {
      const [t, s] = add(...start(c1), c);
      e += p * (c1 === 11 ? (t > 21 ? -1 : stand(t, up)) : best(t, s, up, true));
    }
    return 2 * e;
  };
  let total = 0;
  for (const [up, pu] of P) {
    const dealerBj = up === 11 ? P.get(10) : up === 10 ? P.get(11) : 0;
    for (const [c1, p1] of P) {
      for (const [c2, p2] of P) {
        const p = pu * p1 * p2;
        if ((c1 === 10 && c2 === 11) || (c1 === 11 && c2 === 10)) { total += p * (1 - dealerBj) * (blackjackPays - 1); continue; }
        let e = best(...add(...start(c1), c2), up, true);
        if (split && c1 === c2) e = Math.max(e, splitEv(c1, up));
        total += p * (-dealerBj + (1 - dealerBj) * e);
      }
    }
  }
  return -total;
}

// ---------------------------------------------------------------- Blackjack side bets
const CARDS = [];
for (let r = 0; r < 13; r++) for (let s = 0; s < 4; s++) CARDS.push({ r, s, red: s === 1 || s === 2 });
function perfectPairsEdge(t = SIDE_BETS.perfectPairs) {
  let ret = 0;
  for (const a of CARDS) for (const b of CARDS) {
    if (a.r !== b.r) continue;
    const kind = a.s === b.s ? 'perfect' : a.red === b.red ? 'coloured' : 'mixed';
    ret += (t[kind] + 1) / 52 ** 2;
  }
  return 1 - ret;
}
function twentyOnePlus3Edge(t = SIDE_BETS.twentyOnePlus3) {
  let ret = 0;
  for (const a of CARDS) for (const b of CARDS) for (const c of CARDS) {
    const flush = a.s === b.s && b.s === c.s, trips = a.r === b.r && b.r === c.r;
    const i = [a.r, b.r, c.r].sort((x, y) => x - y);
    const straight = (i[1] === i[0] + 1 && i[2] === i[1] + 1) || (i[0] === 0 && i[1] === 11 && i[2] === 12);
    const k = trips && flush ? 'suitedTrips' : straight && flush ? 'straightFlush' : trips ? 'threeOfAKind' : straight ? 'straight' : flush ? 'flush' : null;
    if (k) ret += (t[k] + 1) / 52 ** 3;
  }
  return 1 - ret;
}

// ---------------------------------------------------------------- Surge Blackjack
// House edge of Surge Blackjack (src/games/surge.js) with optimal play, as a share of everything wagered
// (stake + Surge fee). The player knows this round's surge and any carried charge before acting, so for every
// possible surge layout we solve the best play exactly, valuing a win on a surged total by what the charge is
// worth next round. That worth (G[m] below) is itself solved from the same model (relative value iteration on
// the charge, which converges in one refinement). Split hands each count their own charge, so the result is a
// slight overestimate of the player's return: the real edge is a touch higher. Takes a few minutes:
//   node scripts/house-edge.js --surge
function surgeEdge(cfg = config.surge) {
  const P = [[2, 1 / 13], [3, 1 / 13], [4, 1 / 13], [5, 1 / 13], [6, 1 / 13], [7, 1 / 13], [8, 1 / 13], [9, 1 / 13], [10, 4 / 13], [11, 1 / 13]];
  const add = (t, soft, c) => {
    if (c === 11) return t + 11 <= 21 ? [t + 11, true] : [t + 1, soft];
    t += c;
    return t > 21 && soft ? [t - 10, false] : [t, soft];
  };
  const start = (c) => (c === 11 ? [11, true] : [c, false]);
  const dmemo = new Map();
  const dealer = (t, soft) => {
    const k = `${t},${soft}`;
    if (dmemo.has(k)) return dmemo.get(k);
    let r;
    if (t > 21) r = new Map([[22, 1]]);
    else if (t > 17 || (t === 17 && !(soft && cfg.dealerHitsSoft17))) r = new Map([[t, 1]]);
    else { r = new Map(); for (const [c, p] of P) for (const [k2, v] of dealer(...add(t, soft, c))) r.set(k2, (r.get(k2) || 0) + p * v); }
    dmemo.set(k, r);
    return r;
  };
  // [win, lose] probability standing on t against each up card (dealer has no blackjack).
  const WL = new Float64Array(22 * 12 * 2);
  for (const [up] of P) {
    const out = new Map(); let tot = 0;
    for (const [c, p] of P) {
      if ((up === 11 && c === 10) || (up === 10 && c === 11)) continue;
      tot += p;
      for (const [k, v] of dealer(...add(...start(up), c))) out.set(k, (out.get(k) || 0) + p * v);
    }
    for (let t = 4; t <= 21; t++) {
      let w = 0, l = 0;
      for (const [k, v] of out) { if (k === 22 || t > k) w += v / tot; else if (t < k) l += v / tot; }
      WL[(t * 12 + up) * 2] = w; WL[(t * 12 + up) * 2 + 1] = l;
    }
  }
  const memo = new Float64Array(22 * 2 * 12 * 2);
  // Expected return per 1 staked for one surge layout. M: the charge in play (1 = none). g[t]: what a win on
  // total t is worth next round, gBJ the same for a natural.
  function round(M, g, gBJ) {
    memo.fill(NaN);
    const stand = (t, up, dbl) => {
      if (t > 21) return dbl ? -2 : -1;
      const w = WL[(t * 12 + up) * 2], l = WL[(t * 12 + up) * 2 + 1], e = g[t] || 0;
      return dbl ? w * (M + 1 + e) - 2 * l : w * (M + e) - l;
    };
    const best = (t, soft, up, cd) => {
      if (t > 21) return -1;
      const key = ((t * 2 + (soft ? 1 : 0)) * 12 + up) * 2 + (cd ? 1 : 0);
      if (!Number.isNaN(memo[key])) return memo[key];
      let hit = 0, dbl = 0;
      for (const [c, p] of P) { const [nt, ns] = add(t, soft, c); hit += p * best(nt, ns, up, false); if (cd) dbl += p * stand(nt, up, true); }
      return (memo[key] = Math.max(stand(t, up, false), hit, cd ? dbl : -Infinity));
    };
    const splitEv = (c1, up) => {
      let e = 0;
      for (const [c, p] of P) { const [t, s] = add(...start(c1), c); e += p * (c1 === 11 ? stand(t, up, false) : best(t, s, up, true)); }
      return 2 * e;
    };
    const bj = Math.max(M, 1.5) + gBJ;
    let total = 0;
    for (const [up, pu] of P) {
      const dbj = up === 11 ? 4 / 13 : up === 10 ? 1 / 13 : 0;
      for (const [c1, p1] of P) for (const [c2, p2] of P) {
        const p = pu * p1 * p2;
        if ((c1 === 10 && c2 === 11) || (c1 === 11 && c2 === 10)) { total += p * (1 - dbj) * bj; continue; }
        let e = best(...add(...start(c1), c2), up, true);
        if (c1 === c2) e = Math.max(e, splitEv(c1, up));
        total += p * (-dbj + (1 - dbj) * e);
      }
    }
    return total;
  }
  // Every surge layout with its probability.
  const SL = [17, 18, 19, 20, 21, 'BJ'];
  const vals = Object.entries(cfg.values).map(([m, w]) => [Number(m), w]);
  const vw = vals.reduce((s, x) => s + x[1], 0), cw = Object.values(cfg.counts).reduce((a, b) => a + b, 0);
  const combos = (arr, k) => (k === 0 ? [[]] : arr.flatMap((x, i) => combos(arr.slice(i + 1), k - 1).map((c) => [x, ...c])));
  const assign = (n) => (n === 0 ? [[1, []]] : assign(n - 1).flatMap(([p, a]) => vals.map(([m, w]) => [p * w / vw, [...a, m]])));
  const layouts = [];
  for (const [k, w] of Object.entries(cfg.counts)) {
    const cs = combos(SL, Number(k)), as = assign(Number(k));
    for (const c of cs) for (const [pa, a] of as) layouts.push([w / cw / cs.length * pa, Object.fromEntries(c.map((s, i) => [s, a[i]]))]);
  }
  const Ms = [...new Set([1, ...vals.map(([m]) => m)])], pg = cfg.golden.chance, gp = cfg.golden.pays;
  const withGolden = (m, g, gBJ) => (1 - pg) * round(m, g, gBJ) + pg * round(Math.max(m, gp), g, gBJ);
  // First pass: a charge's worth ignoring what the next round can earn (the same for every layout).
  const G = {};
  const zero = {};
  for (const m of Ms) G[m] = withGolden(m, zero, 0) - withGolden(1, zero, 0);
  // Second pass: every layout, wins on surged totals valued at G.
  const EQ = Object.fromEntries(Ms.map((m) => [m, 0]));
  for (const [p, lay] of layouts) {
    const g = {};
    for (const t of [17, 18, 19, 20, 21]) g[t] = lay[t] ? G[lay[t]] : 0;
    const gBJ = lay.BJ ? G[lay.BJ] : 0;
    for (const m of Ms) EQ[m] += p * withGolden(m, g, gBJ);
  }
  const net = EQ[1] - cfg.fee;
  return { edge: -net / (1 + cfg.fee), edgeOfStake: -net, chargeWorth: Object.fromEntries(Ms.filter((m) => m !== 1).map((m) => [m, EQ[m] - EQ[1]])), layouts: layouts.length };
}

// ---------------------------------------------------------------- Baccarat
// Enumerates every 6-card sequence (values 0-9; 10/J/Q/K count 0) and the bets that depend only on totals.
function baccaratEdges(cfg = config.baccarat) {
  const V = [4 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13, 1 / 13];
  const sb = cfg.sideBets;
  const ret = sb ? { player: 0, banker: 0, tie: 0, playerBonus: 0, bankerBonus: 0 } : { player: 0, banker: 0, tie: 0 };
  const c = [0, 0, 0, 0, 0, 0];
  const rec = (i, pr) => {
    if (i < 6) { for (let v = 0; v < 10; v++) { c[i] = v; rec(i + 1, pr * V[v]); } return; }
    const p0 = (c[0] + c[1]) % 10, b0 = (c[2] + c[3]) % 10;
    let p = p0, b = b0, k = 4, third = null;
    if (p0 < 8 && b0 < 8) {
      if (p <= 5) { third = c[k++]; p = (p + third) % 10; }
      const t = third;
      const draws = t === null ? b <= 5 : b <= 2 || (b === 3 && t !== 8) || (b === 4 && t >= 2 && t <= 7) || (b === 5 && t >= 4 && t <= 7) || (b === 6 && (t === 6 || t === 7));
      if (draws) b = (b + c[k]) % 10;
    }
    const winner = p > b ? 'player' : b > p ? 'banker' : 'tie';
    ret.player += pr * (winner === 'player' ? cfg.payout.player : winner === 'tie' ? 1 : 0);
    ret.banker += pr * (winner === 'banker' ? cfg.payout.banker : winner === 'tie' ? 1 : 0);
    ret.tie += pr * (winner === 'tie' ? cfg.payout.tie : 0);
    if (sb) {
      for (const [side, mine, theirs, natural] of [['player', p, b, p0 >= 8], ['banker', b, p, b0 >= 8]]) {
        let m = 0;
        if (winner === 'tie') m = natural ? sb.bonus.naturalTie : 0;
        else if (winner === side) m = natural ? sb.bonus.natural : sb.bonus.margin[side][mine - theirs] || 0;
        ret[`${side}Bonus`] += pr * m;
      }
    }
  };
  rec(0, 1);
  const out = {};
  for (const [k, v] of Object.entries(ret)) out[k] = 1 - v;
  if (sb) {
    // Pairs only depend on the first two cards of a hand (13 ranks, 4 suits).
    const pair = 1 / 13, perfect = 1 / 52;
    out.playerPair = 1 - pair * sb.playerPair;
    out.bankerPair = out.playerPair;
    out.eitherPair = 1 - (1 - (1 - pair) ** 2) * sb.eitherPair;
    out.perfectPair = 1 - (2 * perfect * (1 - perfect) * sb.perfectPair.one + perfect ** 2 * sb.perfectPair.both);
  }
  return out;
}

// ---------------------------------------------------------------- Plinko, dice, crash, roulette
function plinkoEdge(half, rows) {
  let ret = 0, comb = 1;
  for (let k = 0; k <= rows; k++) {
    ret += (comb / 2 ** rows) * half[Math.min(k, rows - k)];
    comb = (comb * (rows - k)) / (k + 1);
  }
  return 1 - ret;
}

function report() {
  const rows = [];
  const add = (game, bet, edge) => rows.push({ game, bet, edge });
  add('crash', 'any cash-out', config.crash.houseEdge);
  if (config.dice) add('dice', 'any target', config.dice.houseEdge);
  const rl = config.roulette;
  const reds = 7 / rl.slots, green = 1 / rl.slots;
  add('roulette', 'red / black', 1 - reds * rl.payout.red);
  add('roulette', 'green', 1 - green * rl.payout.green);
  if (rl.bonus) {
    // Bonus rounds are secret until betting closes, so the edge that matters is the blend over all rounds.
    const p = rl.bonus.chance, one = `1 in ${Math.round(1 / p)}`;
    add('roulette', `red / black incl. bonus rounds (${one} pays ${rl.bonus.payout.red}x)`, 1 - reds * ((1 - p) * rl.payout.red + p * rl.bonus.payout.red));
    add('roulette', `green incl. bonus rounds (${one} pays ${rl.bonus.payout.green}x)`, 1 - green * ((1 - p) * rl.payout.green + p * rl.bonus.payout.green));
  }
  const redPays = rl.bonus ? (1 - rl.bonus.chance) * rl.payout.red + rl.bonus.chance * rl.bonus.payout.red : rl.payout.red;
  if (rl.jackpot) add('roulette', `red / black, after ${rl.jackpot.contributionPercent}% jackpot contribution${rl.bonus ? ' and bonus rounds' : ''}`, 1 - reds * redPays - rl.jackpot.contributionPercent / 100);
  if (config.plinko) {
    for (const r of config.plinko.rows) for (const [risk, half] of Object.entries(config.plinko.tables[r])) add('plinko', `${r} rows ${risk}`, plinkoEdge(half, r));
    add('plinko', 'extreme', plinkoEdge(config.plinko.extreme.table, config.plinko.extreme.rows));
  }
  const bj = { winPays: 2, ...config.blackjack };
  add('blackjack', 'main bet, perfect strategy', blackjackEdge(bj));
  add('blackjack', 'main bet, perfect strategy, no splitting', blackjackEdge({ ...bj, split: false }));
  add('blackjack', 'Perfect Pairs', perfectPairsEdge());
  add('blackjack', '21+3', twentyOnePlus3Edge());
  for (const [bet, edge] of Object.entries(baccaratEdges())) add('baccarat', bet, edge);
  return rows;
}

if (require.main === module) {
  for (const r of report()) console.log(`${r.game.padEnd(10)} ${r.bet.padEnd(46)} ${(r.edge * 100).toFixed(2).padStart(6)}%`);
  if (process.argv.includes('--surge')) {
    const s = surgeEdge();
    console.log(`${'surge'.padEnd(10)} ${'optimal play, of stake + fee'.padEnd(46)} ${(s.edge * 100).toFixed(2).padStart(6)}%`);
    console.log(`${'surge'.padEnd(10)} ${'optimal play, of the main stake'.padEnd(46)} ${(s.edgeOfStake * 100).toFixed(2).padStart(6)}%`);
    console.log(`${'surge'.padEnd(10)} charge worth next round (x stake): ${Object.entries(s.chargeWorth).map(([m, v]) => `${m}x ${v.toFixed(2)}`).join(', ')}`);
  } else console.log('surge      run with --surge for Surge Blackjack (takes a few minutes)');
}

module.exports = { surgeEdge, blackjackEdge, perfectPairsEdge, twentyOnePlus3Edge, baccaratEdges, plinkoEdge, report };
