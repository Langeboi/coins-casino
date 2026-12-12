// Live wagering progress: active deposit bonuses (45x) and deposit wagering (3x). Shown as a thin bar under the
// balance in the top bar, a section in the balance menu, and on the Bonuses and Withdraw pages. It refreshes a
// moment after every balance change (bets placed and settled), so the bars move as you play.
// Uses app.js helpers ($, esc, api, coins, state...) at call time.

const pctOf = (done, total) => (total > 0 ? Math.min(100, Math.max(0, (100 * done) / total)) : 100);
const fmtPct = (p) => `${p >= 99.95 || p === 0 ? p.toFixed(0) : p.toFixed(1)}%`;

// The two bars (bonus, deposit) as HTML. compact = balance menu size.
function wagerBarsHtml(w, { compact = false } = {}) {
  if (!w) return '';
  const b = w.bonus, d = w.deposit;
  const parts = [];
  if (b) {
    const p = pctOf(b.wagered, b.wagerRequired);
    parts.push(`<div class="wbar wbar-bonus" data-wbar="bonus">
      <div class="wbar-head"><span>${compact ? 'Bonus wagering' : `Bonus ◎ ${coins(b.amount)}`}</span><b class="wbar-pct">${fmtPct(p)}</b></div>
      <div class="wbar-track"><i style="width:${p.toFixed(2)}%"></i></div>
      <div class="wbar-sub"><span class="num">◎ ${coins(b.wagered)} / ${coins(b.wagerRequired)}</span><span>◎ ${coins(Math.max(0, b.wagerRequired - b.wagered))} left</span></div>
    </div>`);
  }
  if (d && d.required > 0 && d.remaining > 0) {
    const p = pctOf(d.wagered, d.required);
    parts.push(`<div class="wbar wbar-dep" data-wbar="deposit">
      <div class="wbar-head"><span>Deposit wagering ${d.multiplier}x</span><b class="wbar-pct">${fmtPct(p)}</b></div>
      <div class="wbar-track"><i style="width:${p.toFixed(2)}%"></i></div>
      <div class="wbar-sub"><span class="num">◎ ${coins(d.wagered)} / ${coins(d.required)}</span><span>◎ ${coins(d.remaining)} left</span></div>
      ${d.feeNow > 0 && !b ? `<div class="wbar-note">Withdrawing now costs a ${d.feePercent}% fee on ◎ ${coins(d.unwagered)} not yet wagered (◎ ${coins(d.feeNow)}).</div>` : ''}
    </div>`);
  }
  return parts.join('');
}

// Thin line under the balance in the top bar: bonus progress if one is active, otherwise deposit wagering.
function wagerMiniHtml(me) {
  const b = me?.bonus, d = me?.wagering;
  if (b) return `<span class="bal-wager bonus" title="Bonus wagering ${fmtPct(pctOf(b.wagered, b.wagerRequired))}"><i style="width:${pctOf(b.wagered, b.wagerRequired).toFixed(2)}%"></i></span>`;
  if (d && d.remaining > 0 && d.required > 0) return `<span class="bal-wager" title="Deposit wagering ${fmtPct(pctOf(d.wagered, d.required))}"><i style="width:${pctOf(d.wagered, d.required).toFixed(2)}%"></i></span>`;
  return '';
}

// Every element showing wagering re-renders from state.me.
function paintWagering() {
  if (!state.me) return;
  const w = { bonus: state.me.bonus, deposit: state.me.wagering };
  const btn = $('#bal-btn');
  if (btn) {
    btn.querySelector('.bal-wager')?.remove();
    btn.insertAdjacentHTML('beforeend', wagerMiniHtml(state.me));
  }
  document.querySelectorAll('[data-wagering]').forEach((el) => { el.innerHTML = wagerBarsHtml(w, { compact: el.dataset.wagering === 'compact' }); });
}

// Refresh shortly after a balance change; bursts of bets make one request.
const wagerLive = { t: null, busy: false, again: false, lastBonus: null };
function refreshWagering(delay = 600) {
  if (!state.me) return;
  clearTimeout(wagerLive.t);
  wagerLive.t = setTimeout(async () => {
    if (wagerLive.busy) { wagerLive.again = true; return; }
    wagerLive.busy = true;
    try {
      const w = await api('/api/wagering');
      if (!state.me) return;
      const had = state.me.bonus;
      state.me.bonus = w.bonus; state.me.wagering = w.deposit;
      if (had && !w.bonus) toast('Bonus wagering complete. Your bonus is now normal Coins and withdrawals are unlocked.');
      paintWagering();
    } catch { /* offline or logged out: keep what we have */ } finally {
      wagerLive.busy = false;
      if (wagerLive.again) { wagerLive.again = false; refreshWagering(0); }
    }
  }, delay);
}
