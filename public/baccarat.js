// Baccarat table: chip betting, main + side bets, animated dealing from the shoe.
// Loaded before app.js; uses its globals ($, esc, coins, sleep, api, toast, guard, refreshMe, setBalance, needLogin, state).

const BAC_CHIPS = [10, 100, 500, 1000, 2500, 10000]; // cents
const BAC_SPOTS = {
  playerBonus: { label: 'P Bonus', hint: 'up to 30:1', side: true },
  playerPair: { label: 'P Pair', side: true },
  perfectPair: { label: 'Perfect Pair', side: true },
  eitherPair: { label: 'Either Pair', side: true },
  bankerPair: { label: 'B Pair', side: true },
  bankerBonus: { label: 'B Bonus', hint: 'up to 30:1', side: true },
  player: { label: 'Player' },
  tie: { label: 'Tie' },
  banker: { label: 'Banker' },
};
const bac = { chip: 100, bets: {}, last: null, undo: [], busy: false, history: null };

const bacOdds = (m) => {
  if (m === 1) return 'push';
  const n = m - 1;
  return Number.isInteger(n) ? `${n}:1` : `${Number(n.toFixed(2))}:1`;
};
function bacPayoutText(kind) {
  const cfg = state.cfg.baccarat;
  const sb = cfg.sideBets || {};
  if (cfg.payout[kind]) return `pays ${bacOdds(cfg.payout[kind])}`;
  if (kind === 'perfectPair' && sb.perfectPair) return `${bacOdds(sb.perfectPair.one)} · both ${bacOdds(sb.perfectPair.both)}`;
  if (sb[kind]) return bacOdds(sb[kind]);
  return BAC_SPOTS[kind].hint || '';
}
const bacChipClass = (c) => `chip-${BAC_CHIPS.includes(c) ? c : BAC_CHIPS.filter((x) => x <= c).pop() || 10}`;
const bacChipLabel = (c) => (c >= 100000 ? `${c / 100000}K` : c >= 100 ? String(c / 100) : (c / 100).toFixed(1).replace(/^0/, ''));
const bacStake = () => Object.values(bac.bets).reduce((s, a) => s + a, 0);

function bacCardHtml(c) {
  const red = ['♥', '♦'].includes(c.suit) ? ' red' : '';
  return `<div class="bc-inner"><div class="bc-face bc-front${red}">
      <span class="bc-corner">${esc(c.rank)}<br>${esc(c.suit)}</span><span class="bc-pip">${esc(c.suit)}</span><span class="bc-corner br">${esc(c.rank)}<br>${esc(c.suit)}</span>
    </div><div class="bc-face bc-back"><span>◎</span></div></div>`;
}
const bacValue = (c) => (c.rank === 'A' ? 1 : ['10', 'J', 'Q', 'K'].includes(c.rank) ? 0 : Number(c.rank));

function viewBaccarat(v) {
  const ic = (d) => `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  v.innerHTML = `
    <div class="bac">
      <div class="bac-head">
        <h1>Baccarat</h1>
        <div class="bac-stats" id="bacStats"></div>
        <button class="btn-ghost bac-rules-btn" id="bacRulesBtn">Payouts &amp; rules</button>
      </div>
      <div class="bac-rules hidden" id="bacRules"></div>
      <section class="bac-stage">
        <div class="bac-shoe" id="bacShoe" aria-hidden="true"><div></div><div></div></div>
        <div class="bac-hand player" id="bacHandP">
          <div class="bac-hand-top"><span class="bac-name">Player</span><span class="bac-score" id="bacScoreP">0</span></div>
          <div class="bac-cards" id="bacCardsP"></div>
        </div>
        <div class="bac-center">
          <div class="bac-idle">Place your bets</div>
          <div class="bac-banner" id="bacBanner"></div>
        </div>
        <div class="bac-hand banker" id="bacHandB">
          <div class="bac-hand-top"><span class="bac-name">Banker</span><span class="bac-score" id="bacScoreB">0</span></div>
          <div class="bac-cards" id="bacCardsB"></div>
        </div>
      </section>
      <div class="bac-mains">${['player', 'tie', 'banker'].map(bacMainHtml).join('')}</div>
      <div class="bac-sides">${['playerPair', 'playerBonus', 'perfectPair', 'eitherPair', 'bankerBonus', 'bankerPair'].map(bacSideHtml).join('')}</div>
      <div class="bac-bar">
        <div class="bac-tray" id="bacChips">${BAC_CHIPS.map((c) => `<button class="bac-chip ${bacChipClass(c)}${c === bac.chip ? ' sel' : ''}" data-chip="${c}" title="${coins(c)} Coins" aria-label="Chip ${coins(c)}">${bacChipLabel(c)}</button>`).join('')}</div>
        <div class="bac-actions">
          <button data-act="undo" title="Undo last chip" aria-label="Undo">${ic('M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3')}<span>Undo</span></button>
          <button data-act="clear" title="Clear all bets" aria-label="Clear">${ic('M6 6l12 12M18 6L6 18')}<span>Clear</span></button>
          <button data-act="double" title="Double all bets" aria-label="Double">${ic('M5 12h14M12 5v14')}<span>Double</span></button>
          <button data-act="rebet" title="Repeat last bet" aria-label="Rebet">${ic('M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5')}<span>Rebet</span></button>
        </div>
        <div class="bac-total"><small>Total bet</small><b class="num"><span class="coin-dot"></span><span id="bacTotal">0.00</span></b></div>
        <button class="bac-deal" id="bacDeal">Deal</button>
      </div>
      <div class="bac-road-card">
        <div class="bac-road-title">Bead road <span class="muted">your last 60 rounds</span></div>
        <div class="bac-road" id="bacRoad"></div>
      </div>
    </div>`;

  $('#bacRules').innerHTML = bacRulesHtml();
  $('#bacRulesBtn').addEventListener('click', () => $('#bacRules').classList.toggle('hidden'));
  v.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => {
    bac.chip = Number(b.dataset.chip);
    v.querySelectorAll('[data-chip]').forEach((x) => x.classList.toggle('sel', x === b));
  }));
  v.querySelectorAll('.bac-spot').forEach((s) => {
    s.addEventListener('click', () => bacAdd(s.dataset.k, bac.chip));
    s.addEventListener('contextmenu', (e) => { e.preventDefault(); bacRemove(s.dataset.k); });
    s.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bacAdd(s.dataset.k, bac.chip); } });
    // hovering an SVG band also lights its label, and the other way round
    s.addEventListener('mouseenter', () => bacSpotEls(s.dataset.k).forEach((x) => x.classList.add('hover')));
    s.addEventListener('mouseleave', () => bacSpotEls(s.dataset.k).forEach((x) => x.classList.remove('hover')));
  });
  v.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => bacAction(b.dataset.act)));
  $('#bacDeal').addEventListener('click', guard(bacDeal));

  bacRenderBets();
  bacRenderRoad();
  if (bac.history === null && state.me) {
    api('/api/bets').then((rows) => {
      if (bac.history !== null) return;
      bac.history = rows.filter((b) => b.game === 'baccarat' && b.result && b.result.winner).reverse().map(bacRoadEntry);
      bacRenderRoad();
    }).catch(() => {});
  }
}

// Every element that stands for one bet spot: the SVG band and its label, or the side-bet circle.
const bacSpotEls = (k) => [...document.querySelectorAll(`.bac [data-k="${k}"]`)];

// A main bet tile (Player, Tie, Banker): label, payout, chip stack and win float.
function bacMainHtml(k) {
  const s = BAC_SPOTS[k];
  return `<div class="bac-spot bac-main ${k}" data-k="${k}" role="button" tabindex="0" aria-label="Bet ${s.label}, ${bacPayoutText(k)}">
    <span class="bac-spot-label">${s.label}</span><span class="bac-spot-pay">${bacPayoutText(k)}</span>
    <div class="bac-stack" id="bacStack-${k}"></div><div class="bac-float" id="bacFloat-${k}"></div></div>`;
}

function bacSideHtml(k) {
  const s = BAC_SPOTS[k];
  return `<div class="bac-spot bac-side ${k}" data-k="${k}" role="button" tabindex="0" title="${s.label}: ${bacPayoutText(k)}">
    <span class="bac-spot-label">${s.label}</span><span class="bac-spot-pay">${bacPayoutText(k)}</span>
    <div class="bac-stack" id="bacStack-${k}"></div><div class="bac-float" id="bacFloat-${k}"></div></div>`;
}

function bacRulesHtml() {
  const sb = state.cfg.baccarat.sideBets;
  if (!sb) return '';
  const pm = sb.bonus.margin.player, bm = sb.bonus.margin.banker;
  return `<div class="bac-rules-grid">
    <div><h2>Main bets</h2>
      <p>Player ${bacPayoutText('player')}, Banker ${bacPayoutText('banker')}, Tie ${bacPayoutText('tie')}. Player and Banker bets are returned on a tie. Standard third-card rules.</p></div>
    <div><h2>Pairs</h2>
      <p><b>Player Pair / Banker Pair</b> ${bacOdds(sb.playerPair)}: the first two cards of that hand share a rank.<br>
      <b>Either Pair</b> ${bacOdds(sb.eitherPair)}: a pair in either hand.<br>
      <b>Perfect Pair</b> ${bacOdds(sb.perfectPair.one)}: same rank and suit in either hand, ${bacOdds(sb.perfectPair.both)} if both hands have one.</p></div>
    <div><h2>Player / Banker Bonus</h2>
      <table class="list"><tr><th></th><th>Player</th><th>Banker</th></tr>
      <tr><td>Natural win</td><td>${bacOdds(sb.bonus.natural)}</td><td>${bacOdds(sb.bonus.natural)}</td></tr><tr><td>Natural tie</td><td>push</td><td>push</td></tr>
      ${[...new Set([...Object.keys(pm), ...Object.keys(bm)])].sort((a, b) => b - a).map((k) => `<tr><td>Win by ${k}</td><td>${pm[k] ? bacOdds(pm[k]) : 'lose'}</td><td>${bm[k] ? bacOdds(bm[k]) : 'lose'}</td></tr>`).join('')}
      <tr><td>Anything else</td><td>lose</td><td>lose</td></tr></table></div>
  </div>`;
}

function bacAdd(kind, amount) {
  if (bac.busy) return;
  if (kind === 'player' && bac.bets.banker) return toast('You can bet on Player or Banker, not both', true);
  if (kind === 'banker' && bac.bets.player) return toast('You can bet on Player or Banker, not both', true);
  bac.bets[kind] = (bac.bets[kind] || 0) + amount;
  bac.undo.push([kind, amount]);
  bacRenderBets(kind);
}
function bacRemove(kind) {
  if (bac.busy || !bac.bets[kind]) return;
  for (let i = bac.undo.length - 1; i >= 0; i--) {
    if (bac.undo[i][0] === kind) { bac.bets[kind] -= bac.undo[i][1]; bac.undo.splice(i, 1); break; }
  }
  if (bac.bets[kind] <= 0) delete bac.bets[kind];
  bacRenderBets();
}
function bacAction(act) {
  if (bac.busy) return;
  if (act === 'undo') {
    const u = bac.undo.pop();
    if (u) { bac.bets[u[0]] -= u[1]; if (bac.bets[u[0]] <= 0) delete bac.bets[u[0]]; }
  } else if (act === 'clear') { bac.bets = {}; bac.undo = []; }
  else if (act === 'double') {
    for (const k of Object.keys(bac.bets)) { bac.undo.push([k, bac.bets[k]]); bac.bets[k] *= 2; }
  } else if (act === 'rebet') {
    if (!bac.last) return toast('No previous bet yet', true);
    bac.bets = { ...bac.last }; bac.undo = Object.entries(bac.bets);
  }
  bacRenderBets();
}

function bacRenderBets(popKind) {
  for (const k of Object.keys(BAC_SPOTS)) {
    const el = $('#bacStack-' + k);
    if (!el) return;
    const amt = bac.bets[k] || 0;
    bacSpotEls(k).forEach((x) => x.classList.toggle('has-bet', amt > 0));
    el.innerHTML = amt ? `<div class="bac-chip mini ${bacChipClass(amt)}${k === popKind ? ' pop' : ''}">${bacChipLabel(amt)}</div><span class="bac-stack-amt">${coins(amt)}</span>` : '';
  }
  $('#bacTotal').textContent = coins(bacStake());
}

function bacSetScore(which, score, cards) {
  const el = $(which === 'P' ? '#bacScoreP' : '#bacScoreB');
  el.textContent = score;
  el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
  el.classList.toggle('natural', cards === 2 && score >= 8);
}

// Fly a card from the shoe into its hand, then flip it face up.
async function bacDealCard(which, c, third) {
  const hand = $(which === 'P' ? '#bacCardsP' : '#bacCardsB');
  const shoe = $('#bacShoe');
  if (!hand || !shoe) return;
  const el = document.createElement('div');
  // The third card lies sideways like at a real table, except on phones where there is no room for it.
  const turn = third && !matchMedia('(max-width: 700px)').matches;
  el.className = 'bc' + (turn ? ' third' : '');
  el.innerHTML = bacCardHtml(c);
  hand.appendChild(el);
  const to = el.getBoundingClientRect(), from = shoe.getBoundingClientRect();
  el.style.transform = `translate(${from.left - to.left}px, ${from.top - to.top}px) rotate(-25deg) scale(.7)`;
  el.style.opacity = '0.4';
  void el.offsetWidth;
  el.classList.add('moving');
  el.style.transform = turn ? 'rotate(90deg)' : '';
  el.style.opacity = '1';
  await sleep(420);
  el.classList.add('up');
  await sleep(360);
}

function bacFloat(kind, text, cls) {
  const el = $('#bacFloat-' + kind);
  if (!el) return;
  el.textContent = text; el.className = 'bac-float show ' + cls;
}

async function bacDeal() {
  if (bac.busy || needLogin()) return;
  const stake = bacStake();
  if (!stake) return toast('Place a bet first: pick a chip and click a spot', true);
  if (stake > state.me.balance) return toast('Not enough Coins for this bet', true);
  bac.busy = true;
  const v = $('.bac');
  v.classList.add('dealing');
  const bets = { ...bac.bets };
  try {
    const body = { bets: Object.fromEntries(Object.entries(bets).map(([k, a]) => [k, a / 100])) };
    const r = await api('/api/games/baccarat', { method: 'POST', body });
    setBalance(state.me.balance - r.stake);
    bac.last = bets;
    // reset table
    $('#bacCardsP').innerHTML = ''; $('#bacCardsB').innerHTML = '';
    $('#bacScoreP').textContent = '0'; $('#bacScoreB').textContent = '0';
    $('#bacScoreP').classList.remove('natural'); $('#bacScoreB').classList.remove('natural');
    $('#bacBanner').className = 'bac-banner';
    $('#bacHandP').classList.remove('won', 'lost'); $('#bacHandB').classList.remove('won', 'lost');
    v.querySelectorAll('[data-k]').forEach((s) => s.classList.remove('won', 'lost', 'push'));
    v.querySelectorAll('.bac-float').forEach((f) => (f.className = 'bac-float'));

    const order = [['P', r.player[0]], ['B', r.banker[0]], ['P', r.player[1]], ['B', r.banker[1]]];
    const sum = { P: 0, B: 0 }, n = { P: 0, B: 0 };
    const show = async (w, c, third) => {
      await bacDealCard(w, c, third);
      sum[w] = (sum[w] + bacValue(c)) % 10; n[w]++;
      bacSetScore(w, sum[w], n[w]);
    };
    for (const [w, c] of order) await show(w, c, false);
    if (r.player[2]) { await sleep(350); await show('P', r.player[2], true); }
    if (r.banker[2]) { await sleep(350); await show('B', r.banker[2], true); }
    await sleep(250);

    // Result
    const banner = $('#bacBanner');
    const label = r.winner === 'tie' ? `Tie ${r.playerTotal}–${r.bankerTotal}` : `${r.winner[0].toUpperCase()}${r.winner.slice(1)} wins ${Math.max(r.playerTotal, r.bankerTotal)}–${Math.min(r.playerTotal, r.bankerTotal)}`;
    banner.innerHTML = `<span>${label}</span>` + (r.payout > 0 ? `<small>You get ${coins(r.payout)}</small>` : '');
    banner.className = `bac-banner show ${r.winner}`;
    if (r.winner !== 'tie') {
      $(r.winner === 'player' ? '#bacHandP' : '#bacHandB').classList.add('won');
      $(r.winner === 'player' ? '#bacHandB' : '#bacHandP').classList.add('lost');
    }
    for (const [k, b] of Object.entries(r.bets)) {
      const mark = (c) => bacSpotEls(k).forEach((x) => x.classList.add(c));
      if (b.payout > b.amount) { mark('won'); bacFloat(k, `+${coins(b.payout - b.amount)}`, 'win'); }
      else if (b.payout === b.amount) { mark('push'); bacFloat(k, 'push', 'push'); }
      else mark('lost');
    }
    // Highlight side outcomes on spots without a bet too, so the result is readable.
    const pp = r.player[0].rank === r.player[1].rank, bp = r.banker[0].rank === r.banker[1].rank;
    const hit = { [r.winner]: true, playerPair: pp, bankerPair: bp, eitherPair: pp || bp };
    for (const [k, on] of Object.entries(hit)) if (on && !r.bets[k]) bacSpotEls(k).forEach((x) => x.classList.add('hit'));

    (bac.history ||= []).push(bacRoadEntry({ result: r }));
    bacRenderRoad();
    await refreshMe();
    await sleep(900);
  } finally {
    // winnings are paid; lost chips leave the table, the layout stays ready for a rebet
    bac.bets = {}; bac.undo = [];
    bacRenderBets();
    v.querySelectorAll('[data-k]').forEach((s) => s.classList.remove('hit'));
    v.classList.remove('dealing');
    bac.busy = false;
  }
}

function bacRoadEntry(b) {
  const r = b.result;
  return { w: r.winner, t: r.winner === 'player' ? r.playerTotal : r.bankerTotal, pp: r.player[0].rank === r.player[1].rank, bp: r.banker[0].rank === r.banker[1].rank };
}

function bacRenderRoad() {
  const road = $('#bacRoad'), stats = $('#bacStats');
  if (!road) return;
  const h = (bac.history || []).slice(-60);
  const cells = h.map((e) => `<div class="bead ${e.w}">${e.w === 'tie' ? 'T' : e.w === 'player' ? 'P' : 'B'}${e.pp ? '<i class="pp"></i>' : ''}${e.bp ? '<i class="bp"></i>' : ''}</div>`);
  while (cells.length < 60) cells.push('<div class="bead empty"></div>');
  road.innerHTML = cells.join('');
  const all = bac.history || [];
  const count = (w) => all.filter((e) => e.w === w).length;
  stats.innerHTML = `<span class="st player">P ${count('player')}</span><span class="st tie">T ${count('tie')}</span><span class="st banker">B ${count('banker')}</span>`;
}
