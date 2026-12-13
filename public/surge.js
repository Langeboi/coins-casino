// Surge Blackjack front end. Shares the card drawing (bjCardEl, bjSetFace, bjScore) and the table styles with
// blackjack.js; adds the surge strip (which final totals carry a multiplier this round), the charge carried to the
// next round, and the golden card. Loaded after blackjack.js, before app.js.

const SG_DEAL_MS = 340;
const SG_STAKE_KEY = 'surge.stake';
const SG_SLOTS = ['17', '18', '19', '20', '21', 'BJ'];

function viewSurge(v) {
  const cfg = state.cfg.surge;
  const feePct = Math.round(cfg.fee * 100);
  const saved = localStorage.getItem(SG_STAKE_KEY) || '1.00';
  v.innerHTML = `
    <div class="bj sg">
      <div class="bj-main">
        <div class="bj-table sg-table" id="sgt">
          <div class="sg-strip" id="sgstrip">${SG_SLOTS.map((s) => `<div class="sg-slot" data-slot="${s}"><b>${s === 'BJ' ? 'BJ' : s}</b><span></span></div>`).join('')}</div>
          <div class="bj-shoe" id="sgshoe"><div></div><div></div><div></div></div>
          <div class="bj-zone bj-dealer"><div class="bj-seat" id="sgdealer"><div class="bj-total hidden"></div><div class="bj-hand"></div></div></div>
          <div class="bj-felt"><div class="bj-arc">SURGE BLACKJACK</div><div class="bj-arc2">Win on a surged total to charge your next hand</div></div>
          <div class="bj-zone bj-players" id="sgplayers"></div>
          <div class="sg-charge hidden" id="sgcharge"></div>
          <div class="bj-tools"><button class="bj-pill" id="sgrules">ⓘ Rules</button></div>
          <div class="bj-actions hidden" id="sgactions">
            <button data-a="hit" class="bj-act">Hit <kbd>H</kbd></button>
            <button data-a="stand" class="bj-act">Stand <kbd>S</kbd></button>
            <button data-a="double" class="bj-act">Double <kbd>D</kbd></button>
            <button data-a="split" class="bj-act">Split <kbd>P</kbd></button>
          </div>
          <div class="bj-banner hidden" id="sgbanner"></div>
          <div class="sg-flash" id="sgflash"></div>
        </div>
        <div class="card bj-controls">
          <div class="bj-bets sg-bets" id="sgbets">
            ${amountInput('sgamt', saved)}
            <div class="sg-cost"><span class="muted small">Surge fee ${feePct}%</span><b id="sgcost"></b></div>
            <button class="btn-primary bj-deal" id="sgdeal">Deal</button>
          </div>
        </div>
      </div>
      <div class="bj-modal hidden" id="sgmodal"><div class="card bj-modal-box"><button class="bj-x" id="sgclose" aria-label="Close">×</button><div id="sgpayouts"></div></div></div>
    </div>`;

  const root = v.querySelector('.sg');
  const ui = { dealer: [], hands: [], busy: false, hand: null, charge: null };
  const players = $('#sgplayers'), dealerSeat = $('#sgdealer'), shoe = $('#sgshoe');

  // ---------------------------------------------------------- Stake, fee and rules
  // A charge waiting for the next hand locks the bet: the only option is a rebet of the same stake.
  const rebetLock = () => !!(ui.charge && ui.hand?.status !== 'active' && !ui.chargeInPlay);
  const stakeCents = () => Math.round(Number($('#sgamt').value) * 100) || 0;
  const feeCents = (s) => Math.max(1, Math.round(s * cfg.fee));
  const drawCost = () => {
    const s = stakeCents();
    $('#sgcost').innerHTML = (s > 0 ? `Total ${coins(s + feeCents(s))}` : '') + (rebetLock() ? ` <span class="sg-hint">⚡ ${ui.charge.mult}x charge: rebet only</span>` : '');
  };
  wireAmount('sgamt');
  $('#sgamt').addEventListener('input', drawCost);
  $('#sgamt').parentElement.querySelectorAll('button').forEach((b) => b.addEventListener('click', drawCost));
  drawCost();

  const modal = $('#sgmodal');
  const values = Object.keys(cfg.values).map(Number).sort((a, b) => a - b);
  const counts = Object.keys(cfg.counts).map(Number).sort((a, b) => a - b);
  const t = (rows) => `<table class="bj-paytable">${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`;
  $('#sgpayouts').innerHTML = `
    <h2>How Surge works</h2>
    <p class="muted">Every round costs your bet plus a ${feePct}% Surge fee. Before the cards come out, ${counts[0]} to ${counts[counts.length - 1]} of the six totals below surge with a multiplier from ${values[0]}x to ${values[values.length - 1]}x.</p>
    <p class="muted">Win a hand on a surged total and that multiplier charges your <b>next</b> round. That round is a rebet: same bet, it can't be changed (you can still double and split). Every winning hand there pays the multiplier to 1. A charge is used up by the next round, win or lose.</p>
    ${t([['Surged totals', '17, 18, 19, 20, 21, Blackjack'], ['Multipliers', values.map((x) => `${x}x`).join(' · ')], ['Surge fee', `${feePct}% of your bet`], ['Win', '1 to 1'], ['Blackjack', '3 to 2'], ['Charged win', 'Multiplier to 1'], ['Golden card win', `${cfg.golden.pays} to 1`]])}
    <h2>Golden card</h2><p class="muted">About 1 in ${Math.round(1 / cfg.golden.chance)} rounds, one of your first two cards is golden. If that hand wins, it pays ${cfg.golden.pays} to 1.</p>
    <p class="muted">Dealer ${cfg.dealerHitsSoft17 ? 'hits' : 'stands on'} soft 17 and checks for blackjack. No insurance. One split; split aces get one card each. Doubles and splits add stake without a fee.</p>
    <p class="muted">Keys: H hit, S stand, D double, P split, Space deal.</p>`;
  $('#sgrules').addEventListener('click', () => modal.classList.remove('hidden'));
  $('#sgclose').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });

  // ---------------------------------------------------------- Surge strip and charge
  function clearStrip() {
    root.querySelectorAll('.sg-slot').forEach((el) => { el.className = 'sg-slot'; el.querySelector('span').textContent = ''; });
  }
  async function showSurge(surge, animate) {
    clearStrip();
    const lit = SG_SLOTS.filter((s) => surge[s]);
    for (const s of lit) {
      const el = root.querySelector(`.sg-slot[data-slot="${s}"]`);
      el.querySelector('span').textContent = `${surge[s]}x`;
      el.classList.add('lit', surge[s] >= 12 ? 'big' : surge[s] >= 5 ? 'mid' : 'low');
      if (animate) { el.classList.add('strike'); sfx?.play?.('tick'); await sleep(260); }
    }
    if (animate && lit.length) {
      const fl = $('#sgflash'); fl.classList.remove('go'); void fl.offsetWidth; fl.classList.add('go');
      await sleep(250);
    }
  }
  function showCharge(charge, { using = false } = {}) {
    ui.charge = charge;
    ui.chargeInPlay = using;
    if (charge && !using) $('#sgamt').value = (charge.cap / 100).toFixed(2);
    const el = $('#sgcharge');
    if (!charge) { el.classList.add('hidden'); drawCost(); setControls(ui.hand); return; }
    el.innerHTML = `<i>⚡</i><b>${charge.mult}x</b><span>${using ? 'charge in play' : `charged · rebet ${coins(charge.cap)}`}</span>`;
    el.className = 'sg-charge' + (using ? ' using' : '');
    drawCost();
    setControls(ui.hand);
  }
  const markSlotWon = (slot) => root.querySelector(`.sg-slot[data-slot="${slot}"]`)?.classList.add('won');

  // ---------------------------------------------------------- Table helpers (same moves as blackjack.js)
  function seat() {
    const el = document.createElement('div');
    el.className = 'bj-seat';
    el.innerHTML = `<div class="bj-total hidden"></div><div class="bj-hand"></div><div class="bj-chip"></div><div class="bj-tag hidden"></div>`;
    players.appendChild(el);
    return el;
  }
  function layout(handEl) {
    const cs = getComputedStyle(handEl);
    const cw = parseFloat(cs.getPropertyValue('--bj-cw')) || 74, fan = parseFloat(cs.getPropertyValue('--bj-fan')) || 26;
    const cards = handEl.querySelectorAll('.bj-card');
    cards.forEach((c, i) => { c.style.left = `${i * fan}px`; c.style.zIndex = i; });
    handEl.style.width = `${cw + (cards.length - 1) * fan}px`;
  }
  function cardEl(c) {
    const el = bjCardEl(c);
    if (c?.golden) el.classList.add('gold');
    return el;
  }
  async function dealTo(seatEl, c, animate = true) {
    const hand = seatEl.querySelector('.bj-hand');
    const el = cardEl(c);
    const faceUp = !c.hidden;
    el.classList.add('down');
    hand.appendChild(el);
    layout(hand);
    if (!animate) { if (faceUp) el.classList.remove('down'); return el; }
    const a = shoe.getBoundingClientRect(), b = el.getBoundingClientRect();
    el.animate([
      { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) rotate(-35deg) scale(.8)`, opacity: 0.4 },
      { transform: 'translate(0, 0) rotate(0) scale(1)', opacity: 1 },
    ], { duration: SG_DEAL_MS, easing: 'cubic-bezier(.2,.8,.25,1)' });
    await sleep(SG_DEAL_MS * 0.55);
    if (faceUp) el.classList.remove('down');
    if (c.golden) { await sleep(120); el.classList.add('reveal'); $('#sgt').classList.add('golden'); await sleep(900); }
    await sleep(SG_DEAL_MS * 0.6);
    return el;
  }
  function setTotal(seatEl, cards, { dealer = false, natural = false } = {}) {
    const t = seatEl.querySelector('.bj-total');
    const vis = cards.filter((c) => c && !c.hidden);
    if (!vis.length) { t.classList.add('hidden'); return; }
    const s = bjScore(vis);
    const bj = !dealer && natural && vis.length === 2 && s.total === 21;
    t.textContent = bj ? 'BJ' : s.soft ? `${s.total - 10}/${s.total}` : s.total;
    t.className = 'bj-total pop' + (s.total > 21 ? ' bust' : s.total === 21 ? ' good' : '');
  }
  function setChip(seatEl, h) {
    seatEl.querySelector('.bj-chip').innerHTML = `<span class="chip${h.doubled ? ' x2' : ''}">◎</span>${coins(h.bet)}${h.golden != null ? '<em class="sg-gold-tag">15x</em>' : ''}`;
  }
  const TAGS = { win: 'Win', blackjack: 'Blackjack', push: 'Push', lose: 'Lose', bust: 'Bust', dealer_blackjack: 'Dealer BJ' };
  function setTag(seatEl, h) {
    const tag = seatEl.querySelector('.bj-tag');
    if (!h.outcome) { tag.classList.add('hidden'); seatEl.classList.remove('won', 'lost', 'pushed', 'sg-boost'); return; }
    const good = ['win', 'blackjack'].includes(h.outcome), push = h.outcome === 'push';
    tag.textContent = (h.multiplier && good ? `${h.multiplier}x ` : '') + TAGS[h.outcome] + (h.payout ? ` +${coins(h.payout)}` : '') + (h.earned ? ` · ⚡${h.earned}x` : '');
    tag.className = 'bj-tag ' + (good ? 'win' : push ? 'push' : 'lose') + (good && h.multiplier ? ' boost' : '');
    seatEl.classList.add(good ? 'won' : push ? 'pushed' : 'lost');
    if (good && h.multiplier) seatEl.classList.add('sg-boost');
  }
  function clearTable() {
    players.innerHTML = '';
    dealerSeat.querySelector('.bj-hand').innerHTML = '';
    dealerSeat.querySelector('.bj-total').classList.add('hidden');
    $('#sgbanner').classList.add('hidden');
    $('#sgt').classList.remove('golden');
    ui.dealer = []; ui.hands = [];
  }

  function setControls(h) {
    const active = !!(h && h.status === 'active');
    const rebet = !active && rebetLock();
    $('#sgbets').classList.toggle('locked', active || ui.busy);
    $('#sgbets').classList.toggle('rebet', rebet);
    root.querySelectorAll('#sgbets input, #sgbets button').forEach((x) => { x.disabled = active || ui.busy || (rebet && x.id !== 'sgdeal'); });
    $('#sgdeal').textContent = rebet ? `Rebet ${coins(ui.charge.cap)}` : 'Deal';
    $('#sgactions').classList.toggle('hidden', !active);
    root.querySelectorAll('[data-a]').forEach((b) => {
      b.disabled = !(active && !ui.busy && (b.dataset.a === 'double' ? h.canDouble : b.dataset.a === 'split' ? h.canSplit : true));
    });
    players.querySelectorAll('.bj-seat').forEach((s, i) => s.classList.toggle('active', active && h.hands.length > 1 && i === h.activeHand));
  }

  async function render(h, { fresh = false, animate = true } = {}) {
    ui.busy = true; setControls(ui.hand);
    try {
      if (fresh) {
        clearTable();
        showCharge(h.carryIn, { using: true });
        await showSurge(h.surge, animate);
      }
      if (h.hands.length > ui.hands.length && ui.hands.length === 1) {
        const old = ui.hands[0];
        const moved = old.el.querySelectorAll('.bj-card')[1];
        const from = moved.getBoundingClientRect();
        moved.remove(); layout(old.el.querySelector('.bj-hand'));
        const s2 = seat();
        const el = await dealTo(s2, { ...h.hands[1].cards[0], golden: false }, false);
        if (h.hands[1].cards[0].golden) el.classList.add('gold');
        const to = el.getBoundingClientRect();
        el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 300, easing: 'ease-out' });
        old.cards = [old.cards[0]];
        ui.hands.push({ el: s2, cards: [h.hands[1].cards[0]] });
        setTotal(old.el, old.cards); setTotal(s2, ui.hands[1].cards);
        await sleep(320);
      }
      while (ui.hands.length < h.hands.length) ui.hands.push({ el: seat(), cards: [] });
      h.hands.forEach((hand, i) => setChip(ui.hands[i].el, hand));

      const steps = [];
      if (fresh && h.hands.length === 1) {
        const p = h.hands[0].cards, d = h.dealer;
        steps.push(['p', 0, p[0]], ['d', d[0]], ['p', 0, p[1]], ['d', d[1]?.hidden ? d[1] : { hidden: true }]);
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
          setTotal(u.el, u.cards, { natural: h.hands.length === 1 });
        } else {
          await dealTo(dealerSeat, st[1], animate);
          ui.dealer.push(st[1]);
          setTotal(dealerSeat, ui.dealer, { dealer: true });
        }
      }
      if (!h.dealer[1]?.hidden && ui.dealer[1]?.hidden) {
        const holeEl = dealerSeat.querySelectorAll('.bj-card')[1];
        bjSetFace(holeEl, h.dealer[1]);
        holeEl.classList.add('down');
        if (animate) await sleep(250);
        holeEl.classList.remove('down');
        ui.dealer[1] = h.dealer[1];
        setTotal(dealerSeat, ui.dealer, { dealer: true });
        if (animate) await sleep(SG_DEAL_MS);
      }
      for (let j = ui.dealer.length; j < h.dealer.length; j++) {
        await dealTo(dealerSeat, h.dealer[j], animate);
        ui.dealer.push(h.dealer[j]);
        setTotal(dealerSeat, ui.dealer, { dealer: true });
      }

      h.hands.forEach((hand, i) => setTag(ui.hands[i].el, hand));
      if (h.status === 'settled') {
        for (const hand of h.hands) if (hand.earned) markSlotWon(hand.outcome === 'blackjack' ? 'BJ' : String(hand.total));
        const main = h.payout, staked = h.hands.reduce((s, x) => s + x.bet, 0);
        const boosted = h.hands.find((x) => x.multiplier && ['win', 'blackjack'].includes(x.outcome));
        const b = $('#sgbanner');
        const label = boosted ? `${boosted.multiplier}x win!` : h.outcome === 'blackjack' ? 'Blackjack!' : h.outcome === 'dealer_blackjack' ? 'Dealer blackjack'
          : main > staked ? 'You win' : main === staked ? 'Push' : h.outcome === 'bust' ? 'Bust' : 'Dealer wins';
        b.innerHTML = `<div>${label}</div>${h.payout ? `<small>Paid ${coins(h.payout)}</small>` : ''}${h.carryOut ? `<small class="sg-next">⚡ ${h.carryOut.mult}x charged for your next hand</small>` : ''}`;
        b.className = 'bj-banner ' + (boosted ? 'win sg-big' : main > staked ? 'win' : main === staked ? 'push' : 'lose');
        showCharge(h.carryOut);
      }
    } finally {
      ui.busy = false;
      ui.hand = h;
      setControls(h);
      drawCost();
    }
  }

  // ---------------------------------------------------------- Actions
  const deal = guard(async () => {
    if (ui.busy || needLogin()) return;
    localStorage.setItem(SG_STAKE_KEY, $('#sgamt').value);
    const s = stakeCents();
    ui.busy = true; setControls(ui.hand);
    let h;
    try { h = await api('/api/games/surge/start', { method: 'POST', body: { amount: $('#sgamt').value } }); } finally { ui.busy = false; setControls(ui.hand); }
    if (state.me) setBalance(state.me.balance - s - feeCents(s));
    await render(h, { fresh: true });
    await refreshMe();
  });
  const act = guard(async (a) => {
    if (ui.busy || !ui.hand || ui.hand.status !== 'active') return;
    const btn = root.querySelector(`[data-a="${a}"]`);
    if (!btn || btn.disabled || btn.offsetParent === null) return;
    ui.busy = true; setControls(ui.hand);
    try {
      const h = await api('/api/games/surge/action', { method: 'POST', body: { action: a } });
      ui.busy = false;
      await render(h);
    } finally { ui.busy = false; setControls(ui.hand); }
    await refreshMe();
  });
  $('#sgdeal').addEventListener('click', deal);
  root.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => act(b.dataset.a)));
  const keys = { h: 'hit', s: 'stand', d: 'double', p: 'split' };
  const onKey = (e) => {
    if (!document.body.contains(root)) { removeEventListener('keydown', onKey); return; }
    if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') modal.classList.add('hidden');
    else if (keys[k]) act(keys[k]);
    else if ((k === ' ' || k === 'enter') && (!ui.hand || ui.hand.status !== 'active')) { e.preventDefault(); deal(); }
  };
  addEventListener('keydown', onKey);

  setControls(null);
  if (state.me) api('/api/games/surge').then((r) => { if (r.hand) render(r.hand, { fresh: true, animate: false }); else showCharge(r.charge); }).catch(() => {});
}
