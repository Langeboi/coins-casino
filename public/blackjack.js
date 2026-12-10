// Blackjack front end: a casino-style table with chip betting spots, insurance, splits, side bets
// and an optional basic strategy hint. Loaded before app.js; only uses app.js helpers ($, api, coins, ...) at call time.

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
// Infinite deck, dealer stands on soft 17, double after split, no surrender.
// Columns: dealer up card 2,3,4,5,6,7,8,9,10,A. H hit, S stand, D double (else hit), X double (else stand), P split.
const BJ_COLS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'A'];
const BJ_HARD = [
  ['8', 'HHHHHHHHHH'], ['9', 'HDDDDHHHHH'], ['10', 'DDDDDDDDHH'], ['11', 'DDDDDDDDDH'], ['12', 'HHSSSHHHHH'],
  ['13', 'SSSSSHHHHH'], ['14', 'SSSSSHHHHH'], ['15', 'SSSSSHHHHH'], ['16', 'SSSSSHHHHH'], ['17', 'SSSSSSSSSS'],
];
const BJ_SOFT = [
  ['A,2', 'HHHDDHHHHH'], ['A,3', 'HHHDDHHHHH'], ['A,4', 'HHDDDHHHHH'], ['A,5', 'HHDDDHHHHH'],
  ['A,6', 'HDDDDHHHHH'], ['A,7', 'SXXXXSSHHH'], ['A,8', 'SSSSSSSSSS'], ['A,9', 'SSSSSSSSSS'],
];
const BJ_PAIRS = [
  ['2,2', 'PPPPPPHHHH'], ['3,3', 'PPPPPPHHHH'], ['4,4', 'HHHPPHHHHH'], ['5,5', 'DDDDDDDDHH'], ['6,6', 'PPPPPHHHHH'],
  ['7,7', 'PPPPPPHHHH'], ['8,8', 'PPPPPPPPPP'], ['9,9', 'PPPPPSPPSS'], ['10,10', 'SSSSSSSSSS'], ['A,A', 'PPPPPPPPPP'],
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


// ------------------------------------------------------------ Chips
// Denominations in cents, with the colours of a real chip set.
const BJ_CHIPS = [
  { v: 10, cls: 'c-white' }, { v: 50, cls: 'c-pink' }, { v: 100, cls: 'c-blue' }, { v: 500, cls: 'c-red' },
  { v: 2500, cls: 'c-green' }, { v: 10000, cls: 'c-black' }, { v: 50000, cls: 'c-purple' },
];
const BJ_SPOTS = ['pp', 'main', 't3'];
const BJ_HINT_KEY = 'bj.hints';
const bjChipLabel = (v) => (v >= 100000 ? `${v / 100000}K` : v >= 100 ? String(v / 100) : `.${String(v).padStart(2, '0').replace(/0$/, '')}`);
function bjChipHtml(v, extra = '') {
  const c = BJ_CHIPS.find((x) => x.v === v) || BJ_CHIPS[0];
  return `<span class="bj-chipface ${c.cls} ${extra}"><span>${bjChipLabel(v)}</span></span>`;
}
// Splits an amount into the largest chips (top of the stack last), capped so a stack stays readable.
function bjChipStack(cents) {
  const out = [];
  for (let i = BJ_CHIPS.length - 1; i >= 0 && out.length < 8; i--) {
    while (cents >= BJ_CHIPS[i].v && out.length < 8) { out.push(BJ_CHIPS[i].v); cents -= BJ_CHIPS[i].v; }
  }
  return out;
}

// ------------------------------------------------------------ View
function viewBlackjack(v) {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(BJ_STAKE_KEY) || '{}'); } catch {}
  // Older versions stored Coins as strings ({ amount, pp, t3 }); spots are now whole cents.
  const cents = (x) => Math.max(0, Math.round(Number(x) || 0));
  const bets = saved.spots ? { pp: cents(saved.spots.pp), main: cents(saved.spots.main), t3: cents(saved.spots.t3) }
    : { pp: cents(Number(saved.pp) * 100), main: cents(Number(saved.amount ?? 1) * 100), t3: cents(Number(saved.t3) * 100) };
  let chip = BJ_CHIPS.some((c) => c.v === saved.chip) ? saved.chip : 100;
  let hints = localStorage.getItem(BJ_HINT_KEY) === '1';
  const history = []; // undo stack of { spot, amount }

  v.innerHTML = `
    <div class="bj">
      <div class="bj-bar">
        <button class="bj-pill" id="bjhints" title="Show the basic strategy play for each hand">💡 Hints <b></b></button>
        <button class="bj-pill" id="bjrules">ⓘ Rules &amp; payouts</button>
      </div>
      <div class="bj-table" id="bjt">
        <div class="bj-felt">
          <div class="bj-tray"></div>
          <div class="bj-shoe" id="bjshoe"><div></div><div></div><div></div></div>
          <div class="bj-zone bj-dealer"><div class="bj-seat" id="bjdealer"><div class="bj-total hidden"></div><div class="bj-hand"></div></div></div>
          <svg class="bj-print" viewBox="0 0 1000 300" preserveAspectRatio="xMidYMin meet" aria-hidden="true">
            <path id="bjarc1" d="M 150 40 Q 500 250 850 40" fill="none" />
            <path id="bjarc2" d="M 110 80 Q 500 320 890 80" fill="none" />
            <path id="bjarc3" d="M 80 128 Q 500 380 920 128" fill="none" />
            <text class="t1"><textPath href="#bjarc1" startOffset="50%" text-anchor="middle">BLACKJACK PAYS 3 TO 2</textPath></text>
            <path class="band" d="M 104 70 Q 500 300 896 70 L 884 100 Q 500 336 116 100 Z" />
            <text class="t2"><textPath href="#bjarc2" startOffset="50%" text-anchor="middle">INSURANCE PAYS 2 TO 1</textPath></text>
            <text class="t3"><textPath href="#bjarc3" startOffset="50%" text-anchor="middle">DEALER MUST DRAW TO 16 AND STAND ON ALL 17s</textPath></text>
          </svg>
          <div class="bj-zone bj-players" id="bjplayers"></div>
          <div class="bj-actions hidden" id="bjactions">
            <button data-a="hit" class="bj-act">Hit</button>
            <button data-a="stand" class="bj-act">Stand</button>
            <button data-a="double" class="bj-act">Double</button>
            <button data-a="split" class="bj-act">Split</button>
          </div>
          <div class="bj-hint hidden" id="bjhint"></div>
          <div class="bj-insure hidden" id="bjinsure">
            <div class="bj-insure-q" id="bjinsureq">Insurance?</div>
            <div class="bj-insure-sub" id="bjinsuresub"></div>
            <div class="bj-insure-btns"><button data-a="insurance" class="bj-act yes">Yes</button><button data-a="noinsurance" class="bj-act no">No</button></div>
          </div>
          <div class="bj-place" id="bjplace">Place your bets</div>
          <div class="bj-spots" id="bjspots">
            <div class="bj-spot side" data-spot="pp"><div class="bj-ring"><div class="bj-stack"></div><span class="bj-spot-name">PERFECT<br>PAIRS</span></div><div class="bj-amt"></div><div class="bj-res"></div></div>
            <div class="bj-spot main" data-spot="main"><div class="bj-ring"><div class="bj-stack"></div><span class="bj-spot-name">BET</span></div><div class="bj-amt"></div></div>
            <div class="bj-spot side" data-spot="t3"><div class="bj-ring"><div class="bj-stack"></div><span class="bj-spot-name">21+3</span></div><div class="bj-amt"></div><div class="bj-res"></div></div>
          </div>
          <div class="bj-banner hidden" id="bjbanner"></div>
        </div>
      </div>
      <div class="bj-rack card" id="bjrack">
        <div class="bj-chips" id="bjchips">${BJ_CHIPS.map((c) => `<button class="bj-chipbtn" data-chip="${c.v}" title="${coins(c.v)} Coins">${bjChipHtml(c.v)}</button>`).join('')}</div>
        <div class="bj-rack-tools">
          <button class="btn-ghost" id="bjundo" title="Undo last chip">↶ Undo</button>
          <button class="btn-ghost" id="bjclear">Clear</button>
          <button class="btn-ghost" id="bjx2">2×</button>
        </div>
        <div class="bj-rack-total"><small>Total bet</small><b id="bjtotal"></b></div>
        <button class="btn-primary bj-deal" id="bjdeal">Deal</button>
      </div>
      <div class="bj-modal hidden" id="bjmodal"><div class="card bj-modal-box"><button class="bj-x" id="bjclose" aria-label="Close">×</button><div id="bjpayouts"><p class="muted">Loading…</p></div></div></div>
    </div>`;

  const root = v.querySelector('.bj');
  const ui = { dealer: [], hands: [], busy: false, hand: null, lastSettled: null };
  const players = $('#bjplayers'), dealerSeat = $('#bjdealer');
  const inRound = () => !!(ui.hand && ui.hand.status === 'active');

  // ---------------------------------------------------------- Betting spots
  const saveStake = () => localStorage.setItem(BJ_STAKE_KEY, JSON.stringify({ spots: bets, chip }));
  function drawSpot(spot, amount) {
    const el = root.querySelector(`[data-spot="${spot}"]`);
    const stack = bjChipStack(amount);
    el.querySelector('.bj-stack').innerHTML = stack.map((c, i) => `<div style="bottom:${i * 4}px;z-index:${i}">${bjChipHtml(c)}</div>`).join('');
    el.querySelector('.bj-amt').textContent = amount ? coins(amount) : '';
    el.classList.toggle('has', amount > 0);
  }
  function drawSpots() {
    BJ_SPOTS.forEach((s) => drawSpot(s, bets[s]));
    $('#bjtotal').textContent = coins(bets.pp + bets.main + bets.t3);
    $('#bjundo').disabled = !history.length || inRound() || ui.busy;
  }
  function clearSideResults() {
    root.querySelectorAll('.bj-spot').forEach((s) => { s.classList.remove('hit', 'miss'); s.querySelector('.bj-res') && (s.querySelector('.bj-res').innerHTML = ''); });
  }
  function addChip(spot, amount) {
    if (inRound() || ui.busy) return;
    if (ui.lastSettled) { clearTable(); ui.lastSettled = null; }
    const max = 1000000; // 10,000 Coins per spot, the API's max bet
    const add = Math.min(amount, max - bets[spot]);
    if (add <= 0) return toast('Maximum bet is 10,000 Coins', true);
    bets[spot] += add;
    history.push({ spot, amount: add });
    const el = root.querySelector(`[data-spot="${spot}"] .bj-ring`);
    el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump');
    saveStake(); drawSpots();
  }
  root.querySelectorAll('[data-spot]').forEach((s) => {
    s.addEventListener('click', () => addChip(s.dataset.spot, chip));
    // Right click takes the spot back to zero.
    s.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (inRound() || ui.busy || !bets[s.dataset.spot]) return;
      history.push({ spot: s.dataset.spot, amount: -bets[s.dataset.spot] });
      bets[s.dataset.spot] = 0; saveStake(); drawSpots();
    });
  });
  function pickChip(val) {
    chip = val;
    root.querySelectorAll('[data-chip]').forEach((b) => b.classList.toggle('on', Number(b.dataset.chip) === chip));
    saveStake();
  }
  root.querySelectorAll('[data-chip]').forEach((b) => b.addEventListener('click', () => pickChip(Number(b.dataset.chip))));
  $('#bjundo').addEventListener('click', () => {
    if (inRound() || ui.busy) return;
    const last = history.pop();
    if (last) { bets[last.spot] = Math.max(0, bets[last.spot] - last.amount); saveStake(); drawSpots(); }
  });
  $('#bjclear').addEventListener('click', () => {
    if (inRound() || ui.busy) return;
    BJ_SPOTS.forEach((s) => { if (bets[s]) history.push({ spot: s, amount: -bets[s] }); bets[s] = 0; });
    saveStake(); drawSpots();
  });
  $('#bjx2').addEventListener('click', () => {
    if (inRound() || ui.busy) return;
    BJ_SPOTS.forEach((s) => { const add = Math.min(bets[s], 1000000 - bets[s]); if (add > 0) { history.push({ spot: s, amount: add }); bets[s] += add; } });
    saveStake(); drawSpots();
  });

  // ---------------------------------------------------------- Hints & rules
  function drawHintsBtn() {
    const b = $('#bjhints');
    b.classList.toggle('on', hints);
    b.querySelector('b').textContent = hints ? 'On' : 'Off';
  }
  $('#bjhints').addEventListener('click', () => { hints = !hints; localStorage.setItem(BJ_HINT_KEY, hints ? '1' : '0'); drawHintsBtn(); setControls(ui.hand); });
  const modal = $('#bjmodal');
  $('#bjrules').addEventListener('click', () => modal.classList.remove('hidden'));
  $('#bjclose').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.classList.add('hidden'); });
  api('/api/games/blackjack/rules').then((r) => {
    const t = (rows) => `<table class="bj-paytable">${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>`;
    const pp = r.sideBets.perfectPairs, t3 = r.sideBets.twentyOnePlus3;
    $('#bjpayouts').innerHTML = `
      <h2>Main bet</h2>${t([['Blackjack', r.blackjackPays === 2.5 ? '3 to 2' : `${r.blackjackPays - 1} to 1`], ['Win', r.winPays === 2 ? '1 to 1' : `${Number((r.winPays - 1).toFixed(2))} to 1`], ['Insurance', `${r.insurancePays || 2} to 1`], ['Push', 'Stake back']])}
      <h2>Perfect Pairs</h2><p class="muted">Your first two cards.</p>${t([['Perfect Pair (same suit)', `${pp.perfect} to 1`], ['Coloured Pair (same colour)', `${pp.coloured} to 1`], ['Mixed Pair', `${pp.mixed} to 1`]])}
      <h2>21+3</h2><p class="muted">Your first two cards plus the dealer's up card.</p>${t([['Suited Trips', `${t3.suitedTrips} to 1`], ['Straight Flush', `${t3.straightFlush} to 1`], ['Three of a Kind', `${t3.threeOfAKind} to 1`], ['Straight', `${t3.straight} to 1`], ['Flush', `${t3.flush} to 1`]])}
      <p class="muted">Dealer ${r.dealerHitsSoft17 ? 'hits' : 'stands on'} soft 17 and checks for blackjack. Insurance (half your bet) is offered when the dealer shows an ace. Double on any two cards, one split per hand, split aces get one card each. Side bets settle on the deal.</p>
      <p class="muted">Keys: H hit, S stand, D double, P split, Y / N insurance, Space deal.</p>`;
  }).catch(() => {});

  // ---------------------------------------------------------- Animation helpers
  const shoe = $('#bjshoe');
  function seat() {
    const el = document.createElement('div');
    el.className = 'bj-seat';
    el.innerHTML = `<div class="bj-total hidden"></div><div class="bj-hand"></div><div class="bj-chip"></div><div class="bj-tag hidden"></div>`;
    players.appendChild(el);
    return el;
  }
  function layout(handEl) {
    const cards = handEl.querySelectorAll('.bj-card');
    cards.forEach((c, i) => { c.style.left = `${i * 24}px`; c.style.top = `${-i * 3}px`; c.style.zIndex = i; });
    handEl.style.width = `${74 + (cards.length - 1) * 24}px`;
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
  function setChip(seatEl, amount, doubled, show) {
    const el = seatEl.querySelector('.bj-chip');
    el.innerHTML = show ? `${bjChipHtml(bjChipStack(amount)[0] || 10, 'sm')}${doubled ? bjChipHtml(bjChipStack(amount / 2)[0] || 10, 'sm dbl') : ''}<span>${coins(amount)}</span>` : '';
  }
  const TAGS = { win: 'Win', blackjack: 'Blackjack', push: 'Push', lose: 'Lose', bust: 'Bust', dealer_blackjack: 'Dealer BJ' };
  function setTag(seatEl, h) {
    const tag = seatEl.querySelector('.bj-tag');
    if (!h.outcome) { tag.classList.add('hidden'); seatEl.classList.remove('won', 'lost', 'pushed'); return; }
    const good = ['win', 'blackjack'].includes(h.outcome), push = h.outcome === 'push';
    tag.textContent = TAGS[h.outcome] + (h.payout && !push ? ` +${coins(h.payout)}` : '');
    tag.className = 'bj-tag ' + (good ? 'win' : push ? 'push' : 'lose');
    seatEl.classList.add(good ? 'won' : push ? 'pushed' : 'lost');
  }

  function showSides(h) {
    const show = (spot, s) => {
      const el = root.querySelector(`[data-spot="${spot}"]`);
      if (!s) return;
      el.classList.add(s.payout ? 'hit' : 'miss');
      el.querySelector('.bj-res').innerHTML = s.payout ? `<b>${esc(s.label)}</b> ${s.odds}:1 · +${coins(s.payout)}` : 'No win';
    };
    show('pp', h.side?.perfectPairs); show('t3', h.side?.twentyOnePlus3);
  }

  function clearTable() {
    players.innerHTML = '';
    dealerSeat.querySelector('.bj-hand').innerHTML = '';
    dealerSeat.querySelector('.bj-total').classList.add('hidden');
    $('#bjbanner').classList.add('hidden');
    clearSideResults();
    ui.dealer = []; ui.hands = [];
  }

  function updateHint(h) {
    const el = $('#bjhint');
    root.querySelectorAll('.bj-act.hint').forEach((b) => b.classList.remove('hint'));
    if (!hints || !h || h.status !== 'active' || h.insuranceOffered || ui.busy) { el.classList.add('hidden'); return; }
    const cur = h.hands[h.activeHand];
    const a = bjAdvice(cur.cards, h.dealer[0], h.canDouble, h.canSplit);
    el.innerHTML = `Basic strategy: <b>${a.action}</b>`;
    el.className = `bj-hint s-${a.code}`;
    root.querySelector(`.bj-actions [data-a="${a.action.toLowerCase()}"]`)?.classList.add('hint');
  }

  function setControls(h) {
    const active = !!(h && h.status === 'active');
    const insure = active && h.insuranceOffered;
    $('#bjactions').classList.toggle('hidden', !active || insure);
    $('#bjinsure').classList.toggle('hidden', !insure || ui.busy);
    if (insure) {
      const pBJ = h.hands[0].cards.length === 2 && h.hands[0].total === 21;
      $('#bjinsureq').textContent = pBJ ? 'Even money?' : 'Insurance?';
      $('#bjinsuresub').textContent = pBJ ? `Take a sure ${coins(h.hands[0].bet * 2)} now (insurance costs ${coins(h.insuranceCost)})` : `Dealer shows an ace · costs ${coins(h.insuranceCost)} · pays 2 to 1`;
    }
    root.querySelectorAll('.bj-actions [data-a], .bj-insure [data-a]').forEach((b) => {
      const ok = active && !ui.busy && (b.dataset.a === 'double' ? h.canDouble : b.dataset.a === 'split' ? h.canSplit : true);
      b.disabled = !ok;
    });
    $('#bjrack').classList.toggle('locked', active || ui.busy);
    $('#bjspots').classList.toggle('locked', active || ui.busy);
    $('#bjdeal').disabled = ui.busy || active;
    $('#bjdeal').textContent = ui.lastSettled ? 'Rebet & deal' : 'Deal';
    $('#bjplace').classList.toggle('hidden', active || ui.busy || !!ui.lastSettled || ui.hands.length > 0);
    $('#bjundo').disabled = !history.length || active || ui.busy;
    players.querySelectorAll('.bj-seat').forEach((s, i) => s.classList.toggle('active', active && !insure && h.hands.length > 1 && i === h.activeHand));
    updateHint(active ? h : null);
  }

  function banner(html, cls) {
    const b = $('#bjbanner');
    b.innerHTML = html;
    b.className = 'bj-banner ' + cls;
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
        const s2 = seat();
        const el = await dealTo(s2, h.hands[1].cards[0], false);
        const to = el.getBoundingClientRect();
        el.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { duration: 300, easing: 'ease-out' });
        old.cards = [old.cards[0]];
        ui.hands.push({ el: s2, cards: [h.hands[1].cards[0]] });
        setTotal(old.el, old.cards); setTotal(s2, ui.hands[1].cards);
        await sleep(320);
      }
      while (ui.hands.length < h.hands.length) ui.hands.push({ el: seat(), cards: [] });
      // Chips sit on the betting spot; a hand only shows its own stake once it was split or doubled.
      h.hands.forEach((hand, i) => setChip(ui.hands[i].el, hand.bet, hand.doubled, h.hands.length > 1 || hand.doubled));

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
        } else {
          await dealTo(dealerSeat, st[1], animate);
          ui.dealer.push(st[1]);
          setTotal(dealerSeat, ui.dealer, { final: 'dealer-hidden' });
        }
      }
      if (fresh) showSides(h);

      // Insurance just settled and the dealer has no blackjack: say so before play goes on.
      if (h.status === 'active' && h.insurance && ui.hand?.insuranceOffered) {
        banner(`<div>No dealer blackjack</div>${h.insurance.bet ? `<small>Insurance lost</small>` : ''}`, 'push');
        setTimeout(() => $('#bjbanner').classList.add('hidden'), 1400);
      }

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
        // The headline follows the main hand(s); side bets and insurance show in the payout line.
        const main = h.hands.reduce((s, x) => s + x.payout, 0), staked = h.hands.reduce((s, x) => s + x.bet, 0);
        const label = h.outcome === 'blackjack' ? 'Blackjack!' : h.outcome === 'dealer_blackjack' ? 'Dealer blackjack'
          : main > staked ? 'You win' : main === staked ? 'Push' : h.outcome === 'bust' ? 'Bust' : 'Dealer wins';
        const ins = h.insurance?.won ? ' · insurance paid' : '';
        banner(`<div>${label}</div>${h.payout ? `<small>Paid ${coins(h.payout)}${ins}</small>` : ''}`, main > staked ? 'win' : main === staked ? 'push' : 'lose');
        ui.lastSettled = h;
      }
    } finally {
      ui.busy = false;
      ui.hand = h;
      setControls(h);
    }
  }

  // ---------------------------------------------------------- Actions
  const deal = guard(async () => {
    if (ui.busy || inRound() || needLogin()) return;
    if (!bets.main) { toast('Place a chip on BET first', true); return; }
    saveStake();
    const body = { amount: (bets.main / 100).toFixed(2), perfectPairs: (bets.pp / 100).toFixed(2), twentyOnePlus3: (bets.t3 / 100).toFixed(2) };
    const total = bets.main + bets.pp + bets.t3;
    if (state.me && total > state.me.balance) { toast('Not enough Coins for this bet', true); return; }
    ui.lastSettled = null;
    clearTable();
    ui.busy = true; setControls(ui.hand);
    let h;
    try { h = await api('/api/games/blackjack/start', { method: 'POST', body }); } finally { ui.busy = false; setControls(ui.hand); }
    if (state.me) setBalance(state.me.balance - total);
    await render(h, { fresh: true });
    await refreshMe();
  });
  const act = guard(async (a) => {
    if (ui.busy || !inRound()) return;
    const btn = root.querySelector(`[data-a="${a}"]`);
    if (!btn || btn.disabled || btn.offsetParent === null) return;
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

  const keys = { h: 'hit', s: 'stand', d: 'double', p: 'split', y: 'insurance', n: 'noinsurance' };
  const onKey = (e) => {
    if (!document.body.contains(root)) { removeEventListener('keydown', onKey); return; }
    if (e.target.matches('input, textarea, select') || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'escape') modal.classList.add('hidden');
    else if (keys[k]) act(keys[k]);
    else if ((k === ' ' || k === 'enter') && !inRound()) { e.preventDefault(); deal(); }
  };
  addEventListener('keydown', onKey);

  pickChip(chip); drawHintsBtn(); drawSpots(); setControls(null);
  // Coming back to an unfinished hand: put its real stakes on the spots, then lay out the cards.
  if (state.me) api('/api/games/blackjack').then((r) => {
    if (!r.hand) return;
    const first = r.hand.hands[0];
    bets.main = first.doubled ? first.bet / 2 : first.bet;
    bets.pp = r.hand.side?.perfectPairs?.bet || 0;
    bets.t3 = r.hand.side?.twentyOnePlus3?.bet || 0;
    drawSpots();
    return render(r.hand, { fresh: true, animate: false });
  }).catch(() => {});
}
