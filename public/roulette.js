// Roulette: one shared wheel. Loaded before app.js and uses its helpers ($, api, esc, coins, toast…) at call time.
const SLOT_COLORS = Array.from({ length: 15 }, (_, i) => (i === 0 ? 'green' : i <= 7 ? 'red' : 'black'));
// Visual order of the wheel: alternate red/black with green in the middle.
const WHEEL = [1, 8, 2, 9, 3, 10, 4, 0, 11, 5, 12, 6, 13, 7, 14];
const SPIN_MS = 6000;
const R_COLORS = ['red', 'green', 'black'];

// Autobet survives leaving and coming back to the page (not a reload).
const autobet = { running: false, settings: null, current: 0, played: 0, profit: 0, placedRound: null };

// Recent-results strips (roulette and Mega Roulette), newest first. Patched in place, keyed by round id: the
// dots already there slide over to make room, the new one pops in at the front and the oldest drops off the
// end. Rebuilding the whole strip made it jump every time a result was added.
function patchHistory(el, items, max, make) {
  items = items.slice(0, max);
  const sig = items.map((h) => h.id).join(',');
  if (el.dataset.sig === sig) return;
  const first = !el.dataset.sig;
  el.dataset.sig = sig;
  const old = new Map([...el.children].map((c) => [c.dataset.k, c]));
  const before = new Map([...old].map(([k, c]) => [k, c.getBoundingClientRect().left]));
  const want = items.map((h) => {
    const k = String(h.id);
    let c = old.get(k);
    if (c) old.delete(k);
    else { c = make(h); c.dataset.k = k; c.dataset.fresh = '1'; }
    return c;
  });
  old.forEach((c) => c.remove());
  want.forEach((c, i) => { if (el.children[i] !== c) el.insertBefore(c, el.children[i] || null); });
  if (first || prefs.reducedMotion()) { want.forEach((c) => delete c.dataset.fresh); return; }
  for (const c of want) {
    if (c.dataset.fresh) {
      delete c.dataset.fresh;
      c.animate([{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1.15)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, easing: 'ease-out' });
    } else {
      const dx = before.get(c.dataset.k) - c.getBoundingClientRect().left;
      if (dx) c.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
}

function viewRoulette(v) {
  const cap = (c) => c[0].toUpperCase() + c.slice(1);
  v.innerHTML = `
    <div class="game-layout">
      <div class="card bet-panel">
        ${panelAmount('ramt')}
        <div class="quick-grid"><button data-add="1">+1</button><button data-add="10">+10</button><button data-add="100">+100</button><button data-clear>Clear</button></div>
      <details class="autobet" id="rauto">
        <summary>Autobet <span id="rautostatus" class="muted"></span></summary>
        <div class="auto-row">
          <label>Amount per color<input id="ab-amt" type="number" step="0.01" min="${(state.cfg?.minBet || 100) / 100}" value="1.00"></label>
          <div class="ab-field"><span>Colors</span><div class="seg" id="ab-colors">${R_COLORS.map((c) => `<button type="button" class="chip chip-${c}" data-abc="${c}">${cap(c)}</button>`).join('')}</div></div>
          <label>Rounds<input id="ab-rounds" type="number" step="1" min="0" value="10" title="0 = until you stop it"></label>
          <div class="ab-field"><span>On loss</span><div class="seg" id="ab-loss"><button type="button" data-loss="same">Same bet</button><button type="button" data-loss="double">Double</button></div></div>
          <label>Stop if down<input id="ab-sl" type="number" step="0.01" min="0" value="0" title="0 = off"></label>
          <button class="btn-primary ab-go" id="ab-go">Start</button>
        </div>
        <p class="muted ab-info" id="ab-info">Bets the same amount on each picked color every round while this tab is open. Wins go back to the base amount.</p>
      </details>
      </div>
      <div class="card game-stage roulette">
      <div class="r-head">
        <h1>Roulette</h1>
        <div class="jackpot" title="Green three rounds in a row pays the jackpot to everyone on green that round, split by stake">
          <span class="jp-label">Green jackpot</span>
          <span class="jp-amt"><span class="c">◎</span> <span id="rjpamt">–</span></span>
          <span class="jp-streak" id="rjpstreak"></span>
        </div>
      </div>
      <div class="reel-wrap"><div class="pointer"></div><div class="reel" id="reel"></div></div>
      <div class="r-timer" id="rtimer"><div class="r-timer-bar" id="rbar"></div><span class="r-timer-label" id="rtime">Connecting…</span></div>
      <div class="r-status">
        <span id="rinfo"></span>
        <div class="history" id="rhist" title="Last results, newest first"></div>
      </div>
      <div class="bet-cols">
        ${R_COLORS.map((c) => `<div class="bet-col">
          <button class="r-bet btn-${c}" data-c="${c}"><b>${cap(c)}</b><span class="r-x">${state.cfg.roulette.payout[c]}x</span></button>
          <div class="col-total" id="rt-${c}"></div>
          <ul class="col-bets" id="rb-${c}"></ul>
        </div>`).join('')}
      </div>
      </div>
    </div>`;
  wireAmount('ramt');
  const amt = $('#ramt');
  v.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => { amt.value = (Number(amt.value || 0) + Number(b.dataset.add)).toFixed(2); }));
  v.querySelector('[data-clear]').addEventListener('click', () => { amt.value = '0.00'; });

  const reel = $('#reel');
  const tiles = [];
  for (let r = 0; r < 8; r++) for (const s of WHEEL) tiles.push(`<div class="tile ${SLOT_COLORS[s]}"><span>${s}</span></div>`);
  reel.innerHTML = tiles.join('');
  const TILE = 76;
  const center = () => reel.parentElement.clientWidth / 2 - TILE / 2 + 3;
  const restAt = (slot, jitter = 0) => {
    reel.style.transition = 'none';
    reel.style.transform = `translateX(${center() - TILE * (WHEEL.length + WHEEL.indexOf(slot)) + jitter}px)`;
  };

  const local = { st: null, offset: 0, animatedRound: null, restSlot: 0, poll: null, raf: null, resultFor: null, resultHtml: '' };
  const alive = () => document.body.contains(v) && v.contains(reel);
  const serverNow = () => Date.now() + local.offset;

  function stop() { clearInterval(local.poll); cancelAnimationFrame(local.raf); }

  async function refresh() {
    if (!alive()) return stop();
    try {
      const t0 = Date.now();
      const st = await api('/api/games/roulette/state');
      local.offset = st.serverTime - (t0 + Date.now()) / 2;
      apply(st);
    } catch { /* keep polling */ }
  }

  function apply(st) {
    if (!alive()) return;
    const prev = local.st;
    local.st = st;
    const r = st.round;
    if (!prev) {
      // First paint: park the wheel on the last result (or the one being shown right now).
      local.restSlot = r?.phase === 'spinning' ? r.slot : st.history[0]?.slot ?? 0;
      restAt(local.restSlot);
      if (r?.phase === 'spinning') local.animatedRound = r.id;
    }
    if (r?.phase === 'spinning' && local.animatedRound !== r.id) spin(r);
    if (r?.phase === 'betting' && prev?.round?.id !== r.id) {
      local.resultHtml = '';
      autobetRound(r);
    }
    // While this round's result is showing, the server still leaves it out of the history (so the spin isn't
    // spoiled for anyone). Keep it in, or the newest dot vanished on the next poll and came back a round later.
    if (r?.phase !== 'spinning') drawHistory(st.history);
    else if (local.resultFor === r.id) drawHistory([{ id: r.id, slot: r.slot, color: r.color }, ...st.history]);
    drawBets(st);
    // The jackpot changes when the round settles, which is when the spin starts. Hold the old
    // value and streak until the wheel stops so the dots don't give the result away.
    if (r?.phase === 'spinning' && local.resultFor !== r.id && $('#rjpstreak').dataset.s !== undefined) return;
    // Plain value, no count-up animation.
    const jpText = coins(st.jackpot.amount);
    if ($('#rjpamt').textContent !== jpText) $('#rjpamt').textContent = jpText;
    const dots = Array.from({ length: st.jackpot.needed }, (_, i) => `<span class="dot ${i < st.jackpot.streak ? 'green' : 'off'}"></span>`).join('');
    const streak = $('#rjpstreak');
    if (streak.dataset.s !== String(st.jackpot.streak)) {
      streak.dataset.s = st.jackpot.streak;
      streak.innerHTML = dots;
      streak.title = `${st.jackpot.streak}/${st.jackpot.needed} greens in a row`;
    }
  }

  async function spin(r) {
    local.animatedRound = r.id;
    const remaining = (r.spinsAt ?? r.bettingEndsAt) + SPIN_MS - serverNow();
    const jitter = (Math.random() - 0.5) * (TILE - 16);
    const target = `translateX(${center() - TILE * (WHEEL.length * 6 + WHEEL.indexOf(r.slot)) + jitter}px)`;
    restAt(local.restSlot);
    reel.offsetWidth; // reflow
    if (remaining > 800) {
      reel.style.transition = `transform ${remaining}ms cubic-bezier(.12,.75,.2,1)`;
      reel.style.transform = target;
      await sleep(remaining + 100);
    } else reel.style.transform = target;
    if (!alive()) return;
    local.restSlot = r.slot;
    restAt(r.slot, jitter);
    showResult(r);
  }

  function showResult(r) {
    local.resultFor = r.id;
    const st = local.st;
    const sameRound = st.round?.id === r.id;
    const hist = sameRound ? [{ id: r.id, slot: r.slot, color: r.color }, ...st.history] : st.history;
    drawHistory(hist);
    const mine = sameRound ? R_COLORS.flatMap((c) => st.bets[c].filter((b) => b.mine)) : [];
    const staked = mine.reduce((s, b) => s + b.amount, 0);
    const won = mine.reduce((s, b) => s + (b.payout || 0) + (b.jackpot || 0), 0);
    const jp = mine.reduce((s, b) => s + (b.jackpot || 0), 0);
    let html = `<b class="${r.color}-txt">${cap(r.color)} ${r.slot}</b>`;
    if (r.jackpotPaid) html += ` · <span class="jp-hit">Jackpot ◎ ${coins(r.jackpotPaid)} paid out</span>`;
    if (staked) html += won ? ` · <span class="win">You won ${coins(won)}${jp ? ` (jackpot ${coins(jp)})` : ''}</span>` : ` · <span class="lose">You lost ${coins(staked)}</span>`;
    local.resultHtml = html;
    drawBets(st);
    if (staked) refreshMe();
    autobetSettled(r.id, staked, won);
  }

  function drawHistory(hist) {
    const seen = new Set();
    patchHistory($('#rhist'), hist.filter((h) => !seen.has(h.id) && seen.add(h.id)), 12, (h) => {
      const d = document.createElement('span');
      d.className = `dot ${h.color}`;
      d.title = `#${h.id}: ${h.slot}`;
      return d;
    });
  }

  // Bet lists are patched in place, keyed by bet id, so the 1s poll never rebuilds them.
  // Only a bet that wasn't there before gets the slide-in animation.
  function drawBets(st) {
    const r = st.round;
    const betting = r?.phase === 'betting';
    const revealed = r?.phase === 'spinning' && local.resultFor === r.id;
    for (const c of R_COLORS) {
      const list = st.bets[c];
      const total = list.reduce((s, b) => s + b.amount, 0);
      const totalHtml = `<span>${list.length} bet${list.length === 1 ? '' : 's'}</span><span><span class="c">◎</span> ${coins(total)}</span>`;
      const tEl = $(`#rt-${c}`);
      if (tEl.dataset.h !== totalHtml) { tEl.dataset.h = totalHtml; tEl.innerHTML = totalHtml; }
      const ul = $(`#rb-${c}`);
      const old = new Map([...ul.children].map((li) => [li.dataset.id, li]));
      let prevEl = null;
      // Only the 10 biggest bets (the list comes sorted by amount), plus your own if it's further down. No scrolling.
      const shown = list.filter((b, i) => i < 10 || b.mine);
      for (const b of shown) {
        const key = String(b.id);
        let li = old.get(key);
        if (li) old.delete(key);
        else {
          li = document.createElement('li');
          li.dataset.id = key;
          li.className = 'new';
          li.innerHTML = '<span class="who"></span><span class="amt"></span>';
          li.addEventListener('animationend', () => li.classList.remove('new'), { once: true });
          li.querySelector('.who').textContent = b.mine ? 'You' : b.name;
        }
        li.classList.toggle('mine', !!b.mine);
        li.classList.toggle('lost', revealed && r.color !== c);
        li.classList.toggle('won', revealed && r.color === c);
        const amt = revealed && r.color === c ? `+${coins(b.payout + (b.jackpot || 0))}` : coins(b.amount);
        const aEl = li.querySelector('.amt');
        if (aEl.textContent !== amt) aEl.textContent = amt;
        const want = prevEl ? prevEl.nextSibling : ul.firstChild;
        if (want !== li) ul.insertBefore(li, want);
        prevEl = li;
      }
      for (const li of old.values()) li.remove();
    }
    v.querySelectorAll('[data-c]').forEach((b) => (b.disabled = !betting));
  }

  // Timer: the fill drains and warms from gold to red, the last 5 seconds tick, then a short
  // red "Bets closing…" phase before the spin.
  function tickClock() {
    if (!alive()) return stop();
    const st = local.st;
    const timer = $('#rtimer'), bar = $('#rbar'), label = $('#rtime'), info = $('#rinfo');
    const setHtml = (el, html) => { if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; } };
    const setMode = (m) => { if (timer.dataset.mode !== m) timer.dataset.mode = m; };
    if (st?.round) {
      const r = st.round;
      const t = serverNow();
      if (r.phase === 'betting' && t < r.bettingEndsAt) {
        const left = r.bettingEndsAt - t;
        const frac = Math.min(1, left / (st.bettingSeconds * 1000));
        bar.style.width = `${frac * 100}%`;
        bar.style.setProperty('--hue', String(Math.round(8 + 37 * Math.min(1, frac * 2)))); // 45 gold → 8 red
        setMode(left <= 5000 ? 'urgent' : 'betting');
        const sec = Math.ceil(left / 1000);
        if (left <= 5000 && timer.dataset.sec !== String(sec)) {
          timer.dataset.sec = sec;
          label.classList.remove('tick'); label.offsetWidth; label.classList.add('tick');
        }
        setHtml(label, `Rolling in <b>${(left / 1000).toFixed(1)}s</b>`);
      } else if (r.phase !== 'spinning') {
        const closingMs = (st.closingSeconds || 0) * 1000;
        const left = Math.max(0, (r.spinsAt ?? r.bettingEndsAt) - t);
        bar.style.width = closingMs ? `${(left / closingMs) * 100}%` : '0%';
        setMode('closing');
        setHtml(label, 'Bets closing…');
      } else {
        bar.style.width = '0%';
        const done = local.resultFor === r.id;
        setMode(done ? 'result' : 'rolling');
        setHtml(label, done ? `Next round in <b>${Math.max(0, (r.nextRoundAt - t) / 1000).toFixed(1)}s</b>` : 'Rolling…');
      }
      // Status line: the result once the wheel stops, otherwise what's on the table.
      if (r.phase === 'spinning' && local.resultFor === r.id) setHtml(info, local.resultHtml);
      else {
        const all = R_COLORS.flatMap((c) => st.bets[c]);
        const players = new Set(all.map((b) => (b.mine ? '\u0000me' : b.name))).size;
        setHtml(info, all.length
          ? `<span class="muted"><span class="c">◎</span> ${coins(all.reduce((s, b) => s + b.amount, 0))} on the table · ${players} player${players === 1 ? '' : 's'}</span>`
          : '<span class="muted">No bets yet this round</span>');
      }
    }
    local.raf = requestAnimationFrame(tickClock);
  }

  async function bet(color, amount) {
    const st = await api('/api/games/roulette/bet', { method: 'POST', body: { color, amount } });
    setBalance(state.me.balance - Math.round(amount * 100));
    apply(st);
  }

  v.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', guard(async () => {
    if (needLogin()) return;
    await bet(b.dataset.c, Number(amt.value));
  })));

  // ---------------------------------------------------------------- Autobet
  // Same amount on each picked color every round. A win goes back to the base amount; a loss keeps it or doubles it.
  const abSel = { colors: new Set(['red']), loss: 'same' };
  const num = (id) => Number($(id).value) || 0;
  function drawPickers() {
    v.querySelectorAll('[data-abc]').forEach((b) => b.classList.toggle('on', abSel.colors.has(b.dataset.abc)));
    v.querySelectorAll('[data-loss]').forEach((b) => b.classList.toggle('on', abSel.loss === b.dataset.loss));
  }
  v.querySelectorAll('[data-abc]').forEach((b) => b.addEventListener('click', () => {
    if (autobet.running) return;
    const c = b.dataset.abc;
    if (abSel.colors.has(c)) abSel.colors.delete(c); else abSel.colors.add(c);
    drawPickers();
  }));
  v.querySelectorAll('[data-loss]').forEach((b) => b.addEventListener('click', () => {
    if (autobet.running) return;
    abSel.loss = b.dataset.loss;
    drawPickers();
  }));
  function readSettings() {
    return {
      amount: Math.round(num('#ab-amt') * 100) / 100, colors: R_COLORS.filter((c) => abSel.colors.has(c)),
      rounds: Math.floor(num('#ab-rounds')), onLoss: abSel.loss, stopLoss: num('#ab-sl'),
    };
  }
  function drawAutobet() {
    const go = $('#ab-go');
    go.textContent = autobet.running ? 'Stop' : 'Start';
    go.className = `ab-go ${autobet.running ? 'btn-red' : 'btn-primary'}`;
    $('#rautostatus').textContent = autobet.running ? '· running' : '';
    if (autobet.settings) {
      $('#ab-info').innerHTML = `Round ${autobet.played}${autobet.settings.rounds ? ` of ${autobet.settings.rounds}` : ''} · Next bet ${autobet.current.toFixed(2)} per color · Profit <span class="${autobet.profit >= 0 ? 'pos' : 'neg'}">${autobet.profit >= 0 ? '+' : ''}${autobet.profit.toFixed(2)}</span>`;
    }
    v.querySelectorAll('.auto-row input').forEach((el) => (el.disabled = autobet.running));
    $('#ab-colors').classList.toggle('locked', autobet.running);
    $('#ab-loss').classList.toggle('locked', autobet.running);
  }
  function stopAutobet(reason) {
    autobet.running = false;
    if (reason && alive()) toast(`Autobet stopped: ${reason}`);
    if (alive()) drawAutobet();
  }
  if (autobet.settings) {
    const s = autobet.settings;
    $('#ab-amt').value = s.amount.toFixed(2); $('#ab-rounds').value = s.rounds; $('#ab-sl').value = s.stopLoss;
    abSel.colors = new Set(s.colors); abSel.loss = s.onLoss;
    if (autobet.running) $('#rauto').open = true;
  }
  drawPickers();
  drawAutobet();
  $('#ab-go').addEventListener('click', () => {
    if (autobet.running) return stopAutobet();
    if (needLogin()) return;
    const s = readSettings();
    if (!(s.amount > 0)) return toast('Set an amount', true);
    if (!s.colors.length) return toast('Pick at least one color', true);
    Object.assign(autobet, { running: true, settings: s, current: s.amount, played: 0, profit: 0, placedRound: null });
    drawAutobet();
    const r = local.st?.round;
    if (r?.phase === 'betting' && r.bettingEndsAt - serverNow() > 1500) autobetRound(r);
  });

  async function autobetRound(r) {
    if (!autobet.running || autobet.placedRound === r.id) return;
    autobet.placedRound = r.id;
    try {
      for (const c of autobet.settings.colors) await bet(c, autobet.current);
    } catch (e) { stopAutobet(e.message); }
  }

  function autobetSettled(roundId, stakedCents, wonCents) {
    if (!autobet.running || autobet.placedRound !== roundId || !stakedCents) return;
    const s = autobet.settings;
    const net = (wonCents - stakedCents) / 100;
    autobet.played++;
    autobet.profit = Math.round((autobet.profit + net) * 100) / 100;
    if (net >= 0) autobet.current = s.amount;
    else if (s.onLoss === 'double') autobet.current = Math.round(autobet.current * 2 * 100) / 100;
    if (s.rounds && autobet.played >= s.rounds) return stopAutobet(`${s.rounds} rounds done`);
    if (s.stopLoss && -autobet.profit >= s.stopLoss) return stopAutobet(`loss limit reached (${autobet.profit.toFixed(2)})`);
    drawAutobet();
  }

  refresh();
  local.poll = setInterval(refresh, 1000);
  local.raf = requestAnimationFrame(tickClock);
}
