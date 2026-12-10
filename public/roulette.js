// Roulette: one shared wheel. Loaded before app.js and uses its helpers ($, api, esc, coins, toast…) at call time.
const SLOT_COLORS = Array.from({ length: 15 }, (_, i) => (i === 0 ? 'green' : i <= 7 ? 'red' : 'black'));
// Visual order of the wheel: alternate red/black with green in the middle.
const WHEEL = [1, 8, 2, 9, 3, 10, 4, 0, 11, 5, 12, 6, 13, 7, 14];
const SPIN_MS = 6000;
const R_COLORS = ['red', 'green', 'black'];

// Autobet survives leaving and coming back to the page (not a reload).
const autobet = { running: false, settings: null, base: null, current: null, played: 0, profit: 0, placedRound: null };

function viewRoulette(v) {
  v.innerHTML = `
    <div class="card roulette">
      <div class="r-head">
        <h1>Roulette</h1>
        <div class="jackpot" id="rjp" title="Green three times in a row pays the jackpot to everyone on green that round, split by stake">
          <div class="jp-label">Green jackpot</div>
          <div class="jp-amt"><span class="c">◎</span> <span id="rjpamt">0.00</span></div>
          <div class="jp-streak" id="rjpstreak"></div>
        </div>
      </div>
      <div class="reel-wrap"><div class="pointer"></div><div class="reel" id="reel"></div></div>
      <div class="r-timer"><div class="r-timer-bar" id="rbar"></div><span id="rtime">Connecting…</span></div>
      <div class="history" id="rhist"></div>
      <div class="result" id="rres"></div>
    </div>
    <div class="card">
      <div class="row">${amountInput('ramt')}
        <div class="amount-tools r-quick"><button data-add="1">+1</button><button data-add="10">+10</button><button data-add="100">+100</button><button data-clear>Clear</button></div>
      </div>
      <div class="bet-cols">
        ${R_COLORS.map((c) => `<div class="bet-col">
          <button class="r-bet btn-${c}" data-c="${c}"><span>Place bet</span><b>${c[0].toUpperCase() + c.slice(1)} · ${state.cfg.roulette.payout[c]}x</b></button>
          <div class="col-total" id="rt-${c}"></div>
          <ul class="col-bets" id="rb-${c}"></ul>
        </div>`).join('')}
      </div>
      <details class="autobet" id="rauto">
        <summary>Autobet <span id="rautostatus" class="muted"></span></summary>
        <div class="auto-grid">
          <label>Red (Coins)<input id="ab-red" type="number" step="0.01" min="0" value="0"></label>
          <label>Green (Coins)<input id="ab-green" type="number" step="0.01" min="0" value="0"></label>
          <label>Black (Coins)<input id="ab-black" type="number" step="0.01" min="0" value="0"></label>
          <label>Rounds (0 = no limit)<input id="ab-rounds" type="number" step="1" min="0" value="10"></label>
          <label>On win<select id="ab-win"><option value="reset">Reset to base</option><option value="same">Keep amounts</option><option value="multiply">Multiply by</option></select></label>
          <label>On loss<select id="ab-loss"><option value="reset">Reset to base</option><option value="same">Keep amounts</option><option value="multiply">Multiply by</option></select></label>
          <label>Win multiplier<input id="ab-winx" type="number" step="0.1" min="1" value="2"></label>
          <label>Loss multiplier<input id="ab-lossx" type="number" step="0.1" min="1" value="2"></label>
          <label>Stop at profit (0 = off)<input id="ab-sp" type="number" step="0.01" min="0" value="0"></label>
          <label>Stop at loss (0 = off)<input id="ab-sl" type="number" step="0.01" min="0" value="0"></label>
        </div>
        <div class="row" style="margin-top:12px"><button class="btn-primary" id="ab-go">Start autobet</button><span class="muted" id="ab-info"></span></div>
        <p class="muted">Autobet places these bets at the start of every round while this tab is open.</p>
      </details>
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

  const local = { st: null, offset: 0, animatedRound: null, restSlot: 0, jpShown: null, jpTarget: 0, poll: null, raf: null, resultFor: null };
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
      $('#rres').innerHTML = '';
      autobetRound(r);
    }
    if (r?.phase !== 'spinning' || local.animatedRound !== r.id || local.resultFor === r.id) drawHistory(st.history);
    drawBets(st);
    local.jpTarget = st.jackpot.amount;
    const dots = Array.from({ length: st.jackpot.needed }, (_, i) => `<span class="dot ${i < st.jackpot.streak ? 'green' : 'off'}"></span>`).join('');
    $('#rjpstreak').innerHTML = `${dots}<span>${st.jackpot.streak}/${st.jackpot.needed} greens</span>`;
  }

  async function spin(r) {
    local.animatedRound = r.id;
    const remaining = r.bettingEndsAt + SPIN_MS - serverNow();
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
    let html = `<span class="${r.color}-txt">${r.color.toUpperCase()} ${r.slot}</span>`;
    if (r.jackpotPaid) html += ` <span class="jp-hit">JACKPOT ◎ ${coins(r.jackpotPaid)} paid out!</span>`;
    if (staked) html += won ? ` · <span class="win">you won ${coins(won)}${jp ? ` (jackpot ${coins(jp)})` : ''}</span>` : ` · <span class="lose">you lost ${coins(staked)}</span>`;
    $('#rres').innerHTML = html;
    v.querySelectorAll('.col-bets li').forEach((li) => li.classList.toggle('lost', li.closest('.bet-col').querySelector('[data-c]').dataset.c !== r.color));
    if (staked) refreshMe();
    autobetSettled(r.id, staked, won);
  }

  function drawHistory(hist) {
    $('#rhist').innerHTML = hist.slice(0, 20).map((h) => `<span class="dot ${h.color}" title="#${h.id}: ${h.slot}"></span>`).join('');
  }

  function drawBets(st) {
    const r = st.round;
    const betting = r?.phase === 'betting';
    const revealed = r?.phase === 'spinning' && local.resultFor === r.id;
    for (const c of R_COLORS) {
      const list = st.bets[c];
      const total = list.reduce((s, b) => s + b.amount, 0);
      $(`#rt-${c}`).innerHTML = `<span>${list.length} bet${list.length === 1 ? '' : 's'}</span><span><span class="c">◎</span> ${coins(total)}</span>`;
      $(`#rb-${c}`).innerHTML = list.map((b) => `<li class="${b.mine ? 'mine' : ''}${revealed && r.color !== c ? ' lost' : ''}">
        <span class="who">${b.mine ? 'You' : esc(b.name)}</span><span class="amt">${revealed && r.color === c ? `+${coins(b.payout + (b.jackpot || 0))}` : coins(b.amount)}</span></li>`).join('');
    }
    v.querySelectorAll('[data-c]').forEach((b) => (b.disabled = !betting));
  }

  function tickClock() {
    if (!alive()) return stop();
    const st = local.st;
    const bar = $('#rbar'), label = $('#rtime');
    if (st?.round) {
      const r = st.round;
      if (r.phase === 'betting') {
        const left = Math.max(0, r.bettingEndsAt - serverNow());
        bar.style.width = `${(left / (st.bettingSeconds * 1000)) * 100}%`;
        label.textContent = left > 0 ? `Rolling in ${(left / 1000).toFixed(1)}s` : 'Rolling…';
      } else {
        bar.style.width = '0%';
        label.textContent = local.resultFor === r.id ? `${r.color.toUpperCase()} ${r.slot} · next round in ${Math.max(0, (r.nextRoundAt - serverNow()) / 1000).toFixed(1)}s` : 'Rolling…';
      }
    }
    // Jackpot counts up smoothly towards the server value.
    if (local.jpShown === null) local.jpShown = local.jpTarget;
    const diff = local.jpTarget - local.jpShown;
    local.jpShown = Math.abs(diff) < 1 ? local.jpTarget : local.jpShown + Math.max(1, Math.abs(diff) * 0.04) * Math.sign(diff);
    $('#rjpamt').textContent = coins(Math.round(local.jpShown));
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
  const num = (id) => Number($(id).value) || 0;
  function readSettings() {
    return {
      amounts: Object.fromEntries(R_COLORS.map((c) => [c, Math.round(num(`#ab-${c}`) * 100) / 100])),
      rounds: Math.floor(num('#ab-rounds')), onWin: $('#ab-win').value, onLoss: $('#ab-loss').value,
      winX: num('#ab-winx') || 1, lossX: num('#ab-lossx') || 1, stopProfit: num('#ab-sp'), stopLoss: num('#ab-sl'),
    };
  }
  function drawAutobet() {
    $('#ab-go').textContent = autobet.running ? 'Stop autobet' : 'Start autobet';
    $('#ab-go').className = autobet.running ? 'btn-red' : 'btn-primary';
    $('#rautostatus').textContent = autobet.running ? '· running' : '';
    $('#ab-info').innerHTML = autobet.settings
      ? `Rounds played ${autobet.played}${autobet.settings.rounds ? ` / ${autobet.settings.rounds}` : ''} · Profit <span class="${autobet.profit >= 0 ? 'pos' : 'neg'}">${autobet.profit >= 0 ? '+' : ''}${autobet.profit.toFixed(2)}</span>`
      : '';
    v.querySelectorAll('.auto-grid input, .auto-grid select').forEach((el) => (el.disabled = autobet.running));
  }
  function stopAutobet(reason) {
    autobet.running = false;
    if (reason && alive()) toast(`Autobet stopped: ${reason}`);
    if (alive()) drawAutobet();
  }
  if (autobet.settings) {
    for (const c of R_COLORS) $(`#ab-${c}`).value = autobet.base[c];
    $('#ab-rounds').value = autobet.settings.rounds; $('#ab-win').value = autobet.settings.onWin; $('#ab-loss').value = autobet.settings.onLoss;
    $('#ab-winx').value = autobet.settings.winX; $('#ab-lossx').value = autobet.settings.lossX;
    $('#ab-sp').value = autobet.settings.stopProfit; $('#ab-sl').value = autobet.settings.stopLoss;
    if (autobet.running) $('#rauto').open = true;
  }
  drawAutobet();
  $('#ab-go').addEventListener('click', () => {
    if (autobet.running) return stopAutobet();
    if (needLogin()) return;
    const s = readSettings();
    if (!R_COLORS.some((c) => s.amounts[c] > 0)) return toast('Set an amount on at least one color', true);
    Object.assign(autobet, { running: true, settings: s, base: { ...s.amounts }, current: { ...s.amounts }, played: 0, profit: 0, placedRound: null });
    drawAutobet();
    const r = local.st?.round;
    if (r?.phase === 'betting' && r.bettingEndsAt - serverNow() > 1500) autobetRound(r);
  });

  async function autobetRound(r) {
    if (!autobet.running || autobet.placedRound === r.id) return;
    autobet.placedRound = r.id;
    try {
      for (const c of R_COLORS) if (autobet.current[c] > 0) await bet(c, autobet.current[c]);
    } catch (e) { stopAutobet(e.message); }
  }

  function autobetSettled(roundId, stakedCents, wonCents) {
    if (!autobet.running || autobet.placedRound !== roundId || !stakedCents) return;
    const s = autobet.settings;
    const net = (wonCents - stakedCents) / 100;
    autobet.played++;
    autobet.profit = Math.round((autobet.profit + net) * 100) / 100;
    const rule = net >= 0 ? [s.onWin, s.winX] : [s.onLoss, s.lossX];
    for (const c of R_COLORS) {
      if (rule[0] === 'reset') autobet.current[c] = autobet.base[c];
      else if (rule[0] === 'multiply') autobet.current[c] = Math.round(autobet.current[c] * rule[1] * 100) / 100;
    }
    if (s.rounds && autobet.played >= s.rounds) return stopAutobet(`${s.rounds} rounds done`);
    if (s.stopProfit && autobet.profit >= s.stopProfit) return stopAutobet(`profit target reached (+${autobet.profit.toFixed(2)})`);
    if (s.stopLoss && -autobet.profit >= s.stopLoss) return stopAutobet(`loss limit reached (${autobet.profit.toFixed(2)})`);
    drawAutobet();
  }

  refresh();
  local.poll = setInterval(refresh, 1000);
  local.raf = requestAnimationFrame(tickClock);
}
