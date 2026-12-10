// Blackjack front end: animated one-by-one dealing, splits, side bets and a live basic strategy guide.
// Loaded before app.js; only uses app.js helpers ($, api, coins, ...) at call time.

const BJ_DEAL_MS = 360;
const BJ_STAKE_KEY = 'bj.stake';

function bjScore(cards) {
  let t = 0, aces = 0;
  for (const c of cards) {
    if (!c || c.hidden) continue;
    if (c.rank === 'A') { aces++; t += 11; } else if (['J', 'Q', 'K'].includes(c.rank)) t += 10; else t += Number(c.rank);
  }
  while (t > 21 && aces) { t -= 10; aces--; }
  return { total: t, soft: aces > 0 && t < 21 };
}
const bjValue = (c) => (c.rank === 'A' ? 11 : ['J', 'Q', 'K'].includes(c.rank) ? 10 : Number(c.rank));

// ------------------------------------------------------------ Basic strategy
// Infinite deck, dealer stands on soft 17, double after split, no surrender, normal wins pay 0.88:1
// (config.blackjack.winPays 1.88). Smaller wins make doubling and splitting worth less, so this chart doubles
// and splits less than the usual even-money one. Recompute it if winPays changes.
// Columns: dealer up card 2,3,4,5,6,7,8,9,10,A. H hit, S stand, D double (else hit), X double (else stand), P split.
const BJ_COLS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];
const BJ_HARD = [
  ['8', 'HHHHHHHHHH'], ['9', 'HHHDDHHHHH'], ['10', 'DDDDDDDHHH'], ['11', 'DDDDDDDDHH'], ['12', 'HHHSSHHHHH'],
  ['13', 'SSSSSHHHHH'], ['14', 'SSSSSHHHHH'], ['15', 'SSSSSHHHHH'], ['16', 'SSSSSHHHHH'], ['17', 'SSSSSSSSSS'],
];
const BJ_SOFT = [
  ['A,2', 'HHHHHHHHHH'], ['A,3', 'HHHHHHHHHH'], ['A,4', 'HHHHDHHHHH'], ['A,5', 'HHHHDHHHHH'],
  ['A,6', 'HHDDDHHHHH'], ['A,7', 'SSSXXSSHHH'], ['A,8', 'SSSSSSSSSS'], ['A,9', 'SSSSSSSSSS'],
];
const BJ_PAIRS = [
  ['2,2', 'HHPPPPHHHH'], ['3,3', 'HHPPPPHHHH'], ['4,4', 'HHHHHHHHHH'], ['5,5', 'DDDDDDDHHH'], ['6,6', 'HPPPPHHHHH'],
  ['7,7', 'PPPPPPHHHH'], ['8,8', 'PPPPPPPPHP'], ['9,9', 'SPPPPSPPSS'], ['10,10', 'SSSSSSSSSS'], ['A,A', 'PPPPPPPPPP'],
];
const BJ_ACTION = { H: 'Hit', S: 'Stand', D: 'Double', X: 'Double', P: 'Split' };

// Returns { table, row, col, code, action } for the current hand.
function bjAdvice(cards, up, canDouble, canSplit) {
  const col = up.rank === 'A' ? 9 : Math.min(bjValue(up), 10) - 2;
  const s = bjScore(cards);
  let table, row;
  if (canSplit && cards.length === 2 && bjValue(cards[0]) === bjValue(cards[1])) {
    table = 'pairs'; row = cards[0].rank === 'A' ? 9 : bjValue(cards[0]) - 2;
  } else if (s.soft && s.total >= 13 && s.total <= 20) {
    table = 'soft'; row = s.total - 13;
  } else if (s.soft) {
    return { table: 'soft', row: -1, col, code: 'S', action: 'Stand' };
  } else {
    table = 'hard'; row = Math.max(0, Math.min(9, s.total - 8));
  }
  const rows = { hard: BJ_HARD, soft: BJ_SOFT, pairs: BJ_PAIRS }[table];
  let code = rows[row][1][col];
  if (code === 'D' && !canDouble) code = 'H';
  if (code === 'X') code = canDouble ? 'D' : 'S';
  return { table, row, col, code, action: BJ_ACTION[code] };
}

function bjChart(title, key, rows) {
  return `<div class="bj-chart" data-chart="${key}"><div class="bj-chart-title">${title}</div>
    <table><tr><th></th>${BJ_COLS.map((c) => `<th>${c}</th>`).join('')}</tr>
    ${rows.map(([label, codes], r) => `<tr><th>${label === '8' && key === 'hard' ? '≤8' : label === '17' ? '17+' : label}</th>${[...codes].map((c, i) => `<td class="s-${c}" data-r="${r}" data-c="${i}">${c === 'X' ? 'Ds' : c}</td>`).join('')}</tr>`).join('')}
    </table></div>`;
}

// ------------------------------------------------------------ Cards
const bjRed = (c) => ['♥', '♦'].includes(c.suit);
function bjCardEl(c) {
  const el = document.createElement('div');
  el.className = 'bj-card';
  el.innerHTML = `<div class="bj-inner"><div class="bj-face bj-front"></div><div class="bj-face bj-back"><span>◎</span></div></div>`;
  bjSetFace(el, c);
  return el;
}
function bjSetFace(el, c) {
  const front = el.querySelector('.bj-front');
  if (!c || c.hidden) { el.classList.add('down'); front.innerHTML = ''; return; }
  el.classList.toggle('red', bjRed(c));
  front.innerHTML = `<div class="bj-corner"><b>${esc(c.rank)}</b><i>${esc(c.suit)}</i></div><div class="bj-pip">${esc(c.suit)}</div><div class="bj-corner br"><b>${esc(c.rank)}</b><i>${esc(c.suit)}</i></div>`;
}

// ------------------------------------------------------------ View
function viewBlackjack(v) {
  const saved = JSON.parse(localStorage.getItem(BJ_STAKE_KEY) || '{}');
  v.innerHTML = `
    <div class="bj">
      <div class="bj-main">
        <div class="bj-table" id="bjt">
          <div class="bj-shoe" id="bjshoe"><div></div><div></div><div></div></div>
          <div class="bj-zone bj-dealer"><div class="bj-seat" id="bjdealer"><div class="bj-total hidden"></div><div class="bj-hand"></div></div></div>
          <div class="bj-felt"><div class="bj-arc">BLACKJACK PAYS 3 TO 2</div><div class="bj-arc2">Other wins pay 0.88 to 1 · Dealer stands on all 17s · Split once · Double on any two cards</div></div>
          <div class="bj-zone bj-players" id="bjplayers"></div>
          <div class="bj-sides" id="bjsides"></div>
          <div class="bj-banner hidden" id="bjbanner"></div>
        </div>
        <div class="card bj-controls">
          <div class="bj-bets" id="bjbets">
            ${amountInput('bamt', saved.amount || '1.00')}
            <label>Perfect Pairs<input id="bjpp" type="number" step="0.01" min="0" value="${esc(saved.pp || '0')}" style="width:110px"></label>
            <label>21+3<input id="bjt3" type="number" step="0.01" min="0" value="${esc(saved.t3 || '0')}" style="width:110px"></label>
            <button class="btn-primary bj-deal" id="bjdeal">Deal</button>
          </div>
          <div class="bj-actions hidden" id="bjactions">
            <button data-a="hit" class="bj-act">Hit <kbd>H</kbd></button>
            <button data-a="stand" class="bj-act">Stand <kbd>S</kbd></button>
            <button data-a="double" class="bj-act">Double <kbd>D</kbd></button>
            <button data-a="split" class="bj-act">Split <kbd>P</kbd></button>
          </div>
        </div>
      </div>
      <aside class="card bj-guide">
        <div class="tabs"><button class="btn-ghost active" data-tab="strategy">Strategy</button><button class="btn-ghost" data-tab="payouts">Payouts</button></div>
        <div data-pane="strategy">
          <div class="bj-advice" id="bjadvice">Deal a hand to see the recommended play.</div>
          ${bjChart('Hard totals', 'hard', BJ_HARD)}${bjChart('Soft totals', 'soft', BJ_SOFT)}${bjChart('Pairs', 'pairs', BJ_PAIRS)}
          <div class="bj-legend"><span class="s-H">H</span> Hit <span class="s-S">S</span> Stand <span class="s-D">D</span> Double, else hit <span class="s-X">Ds</span> Double, else stand <span class="s-P">P</span> Split</div>
        </div>
        <div data-pane="payouts" class="hidden" id="bjpayouts"><p class="muted">Loading…</p></div>
      </aside>
    </div>`;

  const root = v.querySelector('.bj');
  const ui = { dealer: [], hands: [], busy: false, hand: null };
  const players = $('#bjplayers'), dealerSeat = $('#bjdealer');

  // Remember the stake between hands and visits.
  const saveStake = () => localStorage.setItem(BJ_STAKE_KEY, JSON.stringify({ amount: $('#bamt').value, pp: $('#bjpp').value, t3: $('#bjt3').value }));
  wireAmount('bamt');
  ['#bamt', '#bjpp', '#bjt3'].forEach((s) => $(s).addEventListener('change', saveStake));
  $('#bamt').parentElement.querySelectorAll('button').forEach((b) => b.addEventListener('click', saveStake));

  // Tabs
  root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    root.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('active', x === b));
    root.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.tab));
  }));
  api('/api/games/blackjack/rules').then((r) => {
    const t = (rows) => `<table class="bj-paytable">${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`;
    const pp = r.sideBets.perfectPairs, t3 = r.sideBets.twentyOnePlus3;
    $('#bjpayouts').innerHTML = `
      <h2>Main bet</h2>${t([['Blackjack', r.blackjackPays === 2.5 ? '3 to 2' : `${r.blackjackPays - 1} to 1`], ['Win', r.winPays === 2 ? '1 to 1' : `${Number((r.winPays - 1).toFixed(2))} to 1`], ['Push', 'Stake back']])}
      <h2>Perfect Pairs</h2><p class="muted">Your first two cards.</p>${t([['Perfect Pair (same suit)', `${pp.perfect} to 1`], ['Coloured Pair (same colour)', `${pp.coloured} to 1`], ['Mixed Pair', `${pp.mixed} to 1`]])}
      <h2>21+3</h2><p class="muted">Your first two cards plus the dealer's up card.</p>${t([['Suited Trips', `${t3.suitedTrips} to 1`], ['Straight Flush', `${t3.straightFlush} to 1`], ['Three of a Kind', `${t3.threeOfAKind} to 1`], ['Straight', `${t3.straight} to 1`], ['Flush', `${t3.flush} to 1`]])}
      <p class="muted">Dealer ${r.dealerHitsSoft17 ? 'hits' : 'stands on'} soft 17. One split per hand; split aces get one card each. Side bets settle on the deal.</p>`;
  }).catch(() => {});

  // ---------------------------------------------------------- Animation helpers
  const shoe = $('#bjshoe');
  function seat(i) {
    const el = document.createElement('div');
    el.className = 'bj-seat';
    el.innerHTML = `<div class="bj-total hidden"></div><div class="bj-hand"></div><div class="bj-chip"></div><div class="bj-tag hidden"></div>`;
    players.appendChild(el);
    return el;
  }
  function layout(handEl) {
    const cards = handEl.querySelectorAll('.bj-card');
    cards.forEach((c, i) => { c.style.left = `${i * 26}px`; c.style.zIndex = i; });
    handEl.style.width = `${74 + (cards.length - 1) * 26}px`;
  }
  async function dealTo(seatEl, c, animate = true) {
    const hand = seatEl.querySelector('.bj-hand');
    const el = bjCardEl(c);
    const faceUp = !c.hidden;
    el.classList.add('down');
    hand.appendChild(el);
    layout(hand);
    if (!animate) { if (faceUp) el.classList.remove('down'); return el; }
    const a = shoe.getBoundingClientRect(), b = el.getBoundingClientRect();
    const dx = a.left - b.left, dy = a.top - b.top;
    el.animate([
      { transform: `translate(${dx}px, ${dy}px) rotate(-35deg) scale(.8)`, opacity: 0.4 },
      { transform: 'translate(0, 0) rotate(0) scale(1)', opacity: 1 },
    ], { duration: BJ_DEAL_MS, easing: 'cubic-bezier(.2,.8,.25,1)' });
    await sleep(BJ_DEAL_MS * 0.55);
    if (faceUp) el.classList.remove('down');
    await sleep(BJ_DEAL_MS * 0.6);
    return el;
  }
  function setTotal(seatEl, cards, { final = false } = {}) {
    const t = seatEl.querySelector('.bj-total');
    const vis = cards.filter((c) => c && !c.hidden);
    if (!vis.length) { t.classList.add('hidden'); return; }
    const s = bjScore(vis);
    const bj = final !== 'dealer-hidden' && vis.length === 2 && cards.length === 2 && s.total === 21;
    t.textContent = bj ? 'BJ' : s.soft ? `${s.total - 10}/${s.total}` : s.total;
    t.className = 'bj-total pop' + (s.total > 21 ? ' bust' : s.total === 21 ? ' good' : '');
    void t.offsetWidth; t.classList.add('pop');
  }
  function setChip(seatEl, amount, doubled) {
    const chip = seatEl.querySelector('.bj-chip');
    chip.innerHTML = `<span class="chip${doubled ? ' x2' : ''}">◎</span>${coins(amount)}`;
  }
  const TAGS = { win: 'Win', blackjack: 'Blackjack', push: 'Push', lose: 'Lose', bust: 'Bust', dealer_blackjack: 'Dealer BJ' };
  function setTag(seatEl, h) {
    const tag = seatEl.querySelector('.bj-tag');
    if (!h.outcome) { tag.classList.add('hidden'); seatEl.classList.remove('won', 'lost', 'pushed'); return; }
    const good = ['win', 'blackjack'].includes(h.outcome), push = h.outcome === 'push';
    tag.textContent = TAGS[h.outcome] + (h.payout ? ` +${coins(h.payout)}` : '');
    tag.className = 'bj-tag ' + (good ? 'win' : push ? 'push' : 'lose');
    seatEl.classList.add(good ? 'won' : push ? 'pushed' : 'lost');
  }

  function showSides(h) {
    const el = $('#bjsides');
    const pill = (name, s) => (s ? `<div class="bj-side ${s.payout ? 'hit' : 'miss'}"><b>${name}</b>${s.payout ? `${esc(s.label)} ${s.odds}:1 · +${coins(s.payout)}` : 'No win'}</div>` : '');
    el.innerHTML = pill('Perfect Pairs', h.side?.perfectPairs) + pill('21+3', h.side?.twentyOnePlus3);
  }

  function clearTable() {
    players.innerHTML = '';
    dealerSeat.querySelector('.bj-hand').innerHTML = '';
    dealerSeat.querySelector('.bj-total').classList.add('hidden');
    $('#bjsides').innerHTML = '';
    $('#bjbanner').classList.add('hidden');
    ui.dealer = []; ui.hands = [];
  }

  function updateAdvice(h) {
    root.querySelectorAll('.bj-chart td.on, .bj-chart tr.on').forEach((x) => x.classList.remove('on'));
    const adv = $('#bjadvice');
    if (!h || h.status !== 'active') { adv.textContent = 'Deal a hand to see the recommended play.'; adv.className = 'bj-advice'; return; }
    const cur = h.hands[h.activeHand];
    const a = bjAdvice(cur.cards, h.dealer[0], h.canDouble, h.canSplit);
    adv.innerHTML = `Recommended: <b>${a.action}</b> <span class="muted">(${cur.total}${cur.soft ? ' soft' : ''} vs ${esc(h.dealer[0].rank)})</span>`;
    adv.className = `bj-advice s-${a.code}`;
    if (a.row < 0) return;
    const chart = root.querySelector(`[data-chart="${a.table}"]`);
    const cell = chart.querySelector(`td[data-r="${a.row}"][data-c="${a.col}"]`);
    cell.classList.add('on'); cell.parentElement.classList.add('on');
  }

  function setControls(h) {
    const active = h && h.status === 'active';
    $('#bjbets').classList.toggle('hidden', active);
    $('#bjactions').classList.toggle('hidden', !active);
    root.querySelectorAll('[data-a]').forEach((b) => {
      const ok = active && !ui.busy && (b.dataset.a === 'double' ? h.canDouble : b.dataset.a === 'split' ? h.canSplit : true);
      b.disabled = !ok;
      b.classList.toggle('hint', false);
    });
    $('#bjdeal').disabled = ui.busy;
    players.querySelectorAll('.bj-seat').forEach((s, i) => s.classList.toggle('active', active && h.hands.length > 1 && i === h.activeHand));
    updateAdvice(active ? h : null);
  }

  // Animates the table from what is on screen to the new server state, one card at a time.
  async function render(h, { fresh = false, animate = true } = {}) {
    ui.busy = true; setControls(ui.hand);
    try {
      if (fresh) clearTable();
      // A split: move the second card onto its own seat.
      if (h.hands.length > ui.hands.length && ui.hands.length === 1) {
        const old = ui.hands[0];
        const moved = old.el.querySelectorAll('.bj-card')[1];
        const from = moved.getBoundingClientRect();
        moved.remove(); layout(old.el.querySelector('.bj-hand'));
        const s2 = seat(1);
        const el = await dealTo(s2, h.hands[1].cards[0], false);
        const to = el.getBoundingClientRect();
        el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 300, easing: 'ease-out' });
        old.cards = [old.cards[0]];
        ui.hands.push({ el: s2, cards: [h.hands[1].cards[0]] });
        setTotal(old.el, old.cards); setTotal(s2, ui.hands[1].cards);
        await sleep(320);
      }
      while (ui.hands.length < h.hands.length) ui.hands.push({ el: seat(ui.hands.length), cards: [] });
      h.hands.forEach((hand, i) => setChip(ui.hands[i].el, hand.bet, hand.doubled));

      // Build the order the cards come out of the shoe.
      const steps = [];
      if (fresh && h.hands.length === 1) {
        // player, dealer, player, dealer
        const p = h.hands[0].cards, d = h.dealer;
        const holeHidden = d[1]?.hidden;
        steps.push(['p', 0, p[0]], ['d', d[0]], ['p', 0, p[1]], ['d', holeHidden ? d[1] : { hidden: true }]);
        for (let j = 2; j < p.length; j++) steps.push(['p', 0, p[j]]);
      } else {
        h.hands.forEach((hand, i) => { for (let j = ui.hands[i].cards.length; j < hand.cards.length; j++) steps.push(['p', i, hand.cards[j]]); });
        for (let j = ui.dealer.length; j < Math.min(2, h.dealer.length); j++) steps.push(['d', j === 1 && !h.dealer[1].hidden ? { hidden: true } : h.dealer[j]]);
      }
      for (const st of steps) {
        if (st[0] === 'p') {
          const u = ui.hands[st[1]];
          await dealTo(u.el, st[2], animate);
          u.cards.push(st[2]);
          setTotal(u.el, u.cards);
          if (fresh && u.cards.length === 2 && ui.dealer.length >= 1) showSides(h);
        } else {
          await dealTo(dealerSeat, st[1], animate);
          ui.dealer.push(st[1]);
          setTotal(dealerSeat, ui.dealer, { final: 'dealer-hidden' });
        }
      }
      if (fresh) showSides(h);

      // Reveal the hole card, then the dealer draws.
      if (!h.dealer[1]?.hidden && ui.dealer[1]?.hidden) {
        const holeEl = dealerSeat.querySelectorAll('.bj-card')[1];
        bjSetFace(holeEl, h.dealer[1]);
        holeEl.classList.add('down');
        if (animate) await sleep(250);
        holeEl.classList.remove('down');
        ui.dealer[1] = h.dealer[1];
        setTotal(dealerSeat, ui.dealer);
        if (animate) await sleep(BJ_DEAL_MS);
      }
      for (let j = ui.dealer.length; j < h.dealer.length; j++) {
        await dealTo(dealerSeat, h.dealer[j], animate);
        ui.dealer.push(h.dealer[j]);
        setTotal(dealerSeat, ui.dealer);
      }

      h.hands.forEach((hand, i) => setTag(ui.hands[i].el, hand));
      if (h.status === 'settled') {
        const net = h.payout - h.amount;
        const b = $('#bjbanner');
        const label = h.outcome === 'blackjack' ? 'Blackjack!' : net > 0 ? 'You win' : net === 0 ? 'Push' : h.outcome === 'dealer_blackjack' ? 'Dealer blackjack' : h.outcome === 'bust' ? 'Bust' : 'Dealer wins';
        b.innerHTML = `<div>${label}</div>${h.payout ? `<small>Paid ${coins(h.payout)}</small>` : ''}`;
        b.className = 'bj-banner ' + (net > 0 ? 'win' : net === 0 ? 'push' : 'lose');
      }
    } finally {
      ui.busy = false;
      ui.hand = h;
      setControls(h);
    }
  }

  // ---------------------------------------------------------- Actions
  const deal = guard(async () => {
    if (ui.busy || needLogin()) return;
    saveStake();
    const body = { amount: $('#bamt').value, perfectPairs: Number($('#bjpp').value) || 0, twentyOnePlus3: Number($('#bjt3').value) || 0 };
    const total = Math.round((Number(body.amount) + body.perfectPairs + body.twentyOnePlus3) * 100);
    ui.busy = true; setControls(ui.hand);
    let h;
    try { h = await api('/api/games/blackjack/start', { method: 'POST', body }); } finally { ui.busy = false; setControls(ui.hand); }
    if (state.me) setBalance(state.me.balance - total);
    await render(h, { fresh: true });
    await refreshMe();
  });
  const act = guard(async (a) => {
    if (ui.busy || !ui.hand || ui.hand.status !== 'active') return;
    const btn = root.querySelector(`[data-a="${a}"]`);
    if (btn.disabled) return;
    ui.busy = true; setControls(ui.hand);
    try {
      const h = await api('/api/games/blackjack/action', { method: 'POST', body: { action: a } });
      ui.busy = false;
      await render(h);
    } finally { ui.busy = false; setControls(ui.hand); }
    await refreshMe();
  });
  $('#bjdeal').addEventListener('click', deal);
  root.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => act(b.dataset.a)));

  const keys = { h: 'hit', s: 'stand', d: 'double', p: 'split' };
  const onKey = (e) => {
    if (!document.body.contains(root)) { removeEventListener('keydown', onKey); return; }
    if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (keys[k]) act(keys[k]);
    else if ((k === ' ' || k === 'enter') && (!ui.hand || ui.hand.status !== 'active')) { e.preventDefault(); deal(); }
  };
  addEventListener('keydown', onKey);

  setControls(null);
  if (state.me) api('/api/games/blackjack').then((r) => r.hand && render(r.hand, { fresh: true, animate: false })).catch(() => {});
}
