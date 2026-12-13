// Promotions front end: the Rewards page (#/rewards), the Races page (#/races) and the Promotions card on the Admin page.
// Everything from the server goes through esc() or textContent.

const rwFmtLeft = (ms) => {
  if (ms <= 0) return '0s';
  const s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s % 60}s`;
};
const rwModeNote = (mode) => (mode === 'bonus' ? 'paid as a bonus with wagering' : `paid as Coins that count as a deposit (${state.cfg.depositWagering?.multiplier || 3}x wagering)`);
const RW_ICONS = {
  first_bet: '🎲', first_deposit: '💳', wager_1k: '🔥', wager_10k: '💎', wager_100k: '🐋', wager_1m: '👑', multi_10x: '✨', multi_100x: '🚀',
  multi_1000x: '🌟', all_games: '🧭', big_win: '🏆', race_podium: '🥇', rain_catcher: '☔', chatter: '💬',
};

// ------------------------------------------------------------------ Rewards page
async function viewRewards(v) {
  if (needLogin()) return;
  const st = await api('/api/rewards');
  const dc = st.dailyCase, rl = st.reload;
  const reloadCard = (r, label) => {
    if (!r) return '';
    const locked = !r.base;
    const status = r.claimed ? `<span class="rw-pill ok">Claimed ◎ ${coins(r.claimedAmount)}</span>`
      : locked ? `<span class="rw-pill">Unlocks at level ${r.unlockLevel}</span>`
        : r.amount > 0 ? `<button class="btn-green" data-reload="${r.period}">Claim ◎ ${coins(r.amount)}</button>`
          : `<span class="rw-pill warn">Wager to unlock</span>`;
    return `<div class="rw-reload">
      <div><div class="rw-k">${label}</div><div class="rw-big num">◎ ${coins(r.claimed ? r.claimedAmount : r.amount)}</div>
      <div class="muted small">${r.claimed ? `Next in ${rwFmtLeft(r.nextAt - Date.now())}` : locked ? 'Level up to unlock reloads' : `Level ${r.level}: up to ◎ ${coins(r.base)}${r.amount < r.base ? ` · capped by your last ${r.period === 'daily' ? '24h' : '7 days'} of play` : ''}`}</div></div>
      ${status}</div>`;
  };
  const caseTiles = dc.prizes.map((p) => `<div class="rw-tile t${rwTier(p.amount)}"><span class="coin-dot"></span>${coins(p.amount)}<small>${(p.chance * 100).toFixed(p.chance < 0.01 ? 1 : 0)}%</small></div>`).join('');
  const ach = st.achievements;
  const unclaimed = ach.filter((a) => a.done && !a.claimed).length;
  v.innerHTML = `
    <div class="card rw-hero"><div><h1>Rewards</h1><p class="muted" style="margin:0">Free Coins every day: open your daily case, claim reloads, unlock achievements and redeem promo codes. ${state.cfg.chat?.enabled ? 'Catch rains in the chat and climb' : 'Climb'} the <a href="#/races" class="link">wager races</a>.</p></div>
      <form class="rw-promo" id="rw-promo" autocomplete="off"><label>Promo code<div class="row"><input id="rw-code" placeholder="Enter code" maxlength="32" style="text-transform:uppercase"><button class="btn-primary" type="submit">Redeem</button></div></label></form></div>
    <div class="rw-grid">
      <div class="card rw-case">
        <div class="card-head"><h2 style="margin:0">Daily case</h2>${dc.opened ? `<span class="rw-pill ok">Opened today</span>` : ''}</div>
        <div class="rw-reel-wrap"><div class="rw-reel" id="rw-reel">${rwReelHtml(dc.prizes, dc.opened ? dc.opened.index : null)}</div><div class="rw-marker"></div></div>
        <div class="rw-case-foot">${dc.opened ? `<span>You won <b class="num">◎ ${coins(dc.opened.amount)}</b> today. Next case in <b id="rw-next">${rwFmtLeft(dc.nextAt - Date.now())}</b></span>`
          : `<span class="muted small">One free case a day${dc.minLevel ? `, from level ${dc.minLevel}` : ''}${dc.requireDeposit ? ' once you\'ve made a deposit' : ''}. Provably fair with your own seed.</span><button class="btn-green" id="rw-open">Open free case</button>`}</div>
        <details class="rw-odds"><summary>Prizes and odds</summary><div class="rw-tiles">${caseTiles}</div></details>
      </div>
      <div class="card"><div class="card-head"><h2 style="margin:0">Reloads</h2></div>
        ${rl ? `${reloadCard(rl.daily, 'Daily reload')}${reloadCard(rl.weekly, 'Weekly reload')}
        <p class="muted small" style="margin:10px 0 0">Your reload grows with your level. It's never more than ${Math.round(rl.capEdgeShare * 100)}% of the house edge on what you played in the period before, so keep playing to unlock the full amount.</p>` : '<p class="muted">Reloads are turned off right now.</p>'}
      </div>
    </div>
    <div class="card"><div class="card-head"><h2 style="margin:0">Achievements</h2><span class="muted small">${ach.filter((a) => a.claimed).length} / ${ach.length} claimed${unclaimed ? ` · <b class="win">${unclaimed} ready</b>` : ''}</span></div>
      <div class="rw-ach">${ach.map((a) => `<div class="rw-a ${a.claimed ? 'claimed' : a.done ? 'ready' : ''}">
        <div class="rw-a-ico" aria-hidden="true">${RW_ICONS[a.id] || '★'}</div>
        <div class="rw-a-body"><b>${esc(a.name)}</b><span class="muted small">${esc(a.description)}</span>
          ${a.goal > 1 && !a.done ? `<div class="lvl-progress"><i style="width:${Math.max(2, (100 * a.progress) / a.goal)}%"></i></div><span class="muted small num">${a.goal >= 100_00 ? `${coins(a.progress)} / ${coins(a.goal)}` : `${a.progress} / ${a.goal}`}</span>` : ''}</div>
        <div class="rw-a-act">${a.claimed ? '<span class="rw-pill ok">✓</span>' : a.done ? `<button class="btn-green" data-ach="${esc(a.id)}">${a.reward ? `◎ ${coins(a.reward)}` : 'Claim'}</button>` : a.reward ? `<span class="rw-pill num">◎ ${coins(a.reward)}</span>` : '<span class="rw-pill">Badge</span>'}</div>
      </div>`).join('')}</div></div>
    <div class="card"><h2>How free rewards work</h2>
      <ul class="muted small rw-rules">
        <li>Rain, race prizes, reloads, the daily case and achievements are ${rwModeNote(st.modes.reload)}: play them through ${st.depositWagering}x or the early-withdrawal fee applies to that part.</li>
        <li>Promo codes say how they're paid when you redeem them. A bonus code locks withdrawals until its wagering is done, like a deposit bonus.</li>
        <li>One account per player. Rewards claimed from several accounts on the same network are refused.</li>
      </ul>
      ${st.history.length ? `<table class="list small"><tr><th>When</th><th>Reward</th><th>Amount</th></tr>${st.history.map((h) => `<tr><td>${esc(new Date(h.created_at).toLocaleString())}</td><td>${esc(rwKind(h.kind))}</td><td class="num">◎ ${coins(h.amount)}</td></tr>`).join('')}</table>` : ''}
    </div>`;

  rwCenter($('#rw-reel'), 8);
  $('#rw-promo').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/promo/redeem', { method: 'POST', body: { code: $('#rw-code').value } });
    setBalance(r.balance);
    toast(`Code ${r.code}: ◎ ${coins(r.amount)} added${r.mode === 'bonus' ? ` as a bonus (${r.wagerMultiplier}x wagering)` : ''}`);
    $('#rw-code').value = '';
  }));
  v.querySelectorAll('[data-reload]').forEach((b) => b.addEventListener('click', guard(async () => {
    b.disabled = true;
    const r = await api(`/api/rewards/reload/${b.dataset.reload}`, { method: 'POST' }).finally(() => { b.disabled = false; });
    setBalance(r.balance); toast(`Reload claimed: ◎ ${coins(r.amount)}`); viewRewards(v);
  })));
  v.querySelectorAll('[data-ach]').forEach((b) => b.addEventListener('click', guard(async () => {
    b.disabled = true;
    const r = await api(`/api/rewards/achievements/${encodeURIComponent(b.dataset.ach)}/claim`, { method: 'POST' }).finally(() => { b.disabled = false; });
    if (r.balance !== null) setBalance(r.balance);
    toast(r.amount ? `Achievement reward: ◎ ${coins(r.amount)}` : 'Badge unlocked'); viewRewards(v);
  })));
  const openBtn = $('#rw-open');
  if (openBtn) openBtn.addEventListener('click', guard(async () => {
    openBtn.disabled = true;
    let r;
    try { r = await api('/api/rewards/case', { method: 'POST' }); } catch (e) { openBtn.disabled = false; throw e; }
    await rwSpin($('#rw-reel'), dc.prizes, r.index);
    setBalance(r.balance);
    toast(`You won ◎ ${coins(r.amount)}!`);
    viewRewards(v);
  }));
}
const rwKind = (k) => ({ rain: 'Chat rain', race: 'Race prize', reload_daily: 'Daily reload', reload_weekly: 'Weekly reload', daily_case: 'Daily case', achievement: 'Achievement', promo: 'Promo code' }[k] || k);
const rwTier = (cents) => (cents >= 100_00 ? 4 : cents >= 10_00 ? 3 : cents >= 1_00 ? 2 : cents >= 50 ? 1 : 0);

// The case reel: a strip of prize tiles that slides and stops with the prize under the marker.
const RW_REEL_LEN = 48, RW_REEL_STOP = 40;
function rwReelHtml(prizes, landIndex) {
  // Fill by weight so the strip looks like the odds; tile RW_REEL_STOP is the one that lands.
  const pool = [];
  prizes.forEach((p, i) => { for (let k = 0; k < Math.max(1, Math.round(p.chance * 30)); k++) pool.push(i); });
  let seed = 7;
  const tiles = Array.from({ length: RW_REEL_LEN }, () => { seed = (seed * 9301 + 49297) % 233280; return pool[Math.floor((seed / 233280) * pool.length)]; });
  if (landIndex !== null && landIndex !== undefined) tiles[8] = landIndex; // already opened: show today's prize under the marker
  return tiles.map((i, n) => `<div class="rw-tile t${rwTier(prizes[i].amount)}" data-n="${n}"><span class="coin-dot"></span>${coins(prizes[i].amount)}</div>`).join('');
}
// Slides the reel so tile n sits under the marker in the middle.
function rwCenter(reel, n, offset = 0) {
  const tile = reel.children[n], wrap = reel.parentElement;
  reel.style.transform = `translateX(${-(tile.offsetLeft + tile.offsetWidth / 2 - wrap.clientWidth / 2) + offset}px)`;
}
async function rwSpin(reel, prizes, index) {
  const stop = reel.children[RW_REEL_STOP];
  stop.className = `rw-tile t${rwTier(prizes[index].amount)}`;
  stop.innerHTML = `<span class="coin-dot"></span>${coins(prizes[index].amount)}`;
  const jitter = (Math.random() - 0.5) * (stop.offsetWidth * 0.6); // looks only: the prize was decided by the server
  reel.style.transition = 'transform 4.2s cubic-bezier(.12,.8,.18,1)';
  rwCenter(reel, RW_REEL_STOP, jitter);
  await sleep(4400);
  stop.classList.add('won');
  await sleep(700);
}

// ------------------------------------------------------------------ Races page
async function viewRaces(v) {
  let st = await api('/api/races');
  const board = (r, period) => {
    const title = period === 'daily' ? 'Daily race' : 'Weekly race';
    return `<div class="card race" data-race="${period}">
      <div class="race-head"><div><div class="rw-k">${title}</div><div class="race-pool num">◎ ${coins(r.pool)}</div><div class="muted small">prize pool · top ${r.prizes.length} paid</div></div>
        <div class="race-timer"><span class="muted small">Ends in</span><b class="num" data-ends="${r.endsAt}">${rwFmtLeft(r.endsAt - Date.now())}</b></div></div>
      ${r.me ? `<div class="race-me"><span>Your place</span><b class="num">${r.me.place ? `#${r.me.place}` : '–'}</b><span>Wagered</span><b class="num">◎ ${coins(r.me.wagered)}</b>
        ${r.me.prize ? `<span>Prize now</span><b class="num win">◎ ${coins(r.me.prize)}</b>` : ''}${r.me.qualifies ? '' : `<span class="muted small">Wager ◎ ${coins(r.minWager)} to qualify</span>`}</div>` : ''}
      <table class="list race-table"><tr><th>#</th><th>Player</th><th>Wagered</th><th>Prize</th></tr>
        ${Array.from({ length: Math.max(r.prizes.length, r.leaderboard.length) }, (_, i) => {
          const row = r.leaderboard[i];
          return `<tr class="${row?.you ? 'you' : ''} p${i + 1}"><td><span class="race-place">${i + 1}</span></td><td>${row ? esc(row.name) + (row.you ? ' <span class="rw-pill ok">You</span>' : '') : '<span class="muted">–</span>'}</td>
            <td class="num">${row ? `◎ ${coins(row.wagered)}` : ''}</td><td class="num">${r.prizes[i] ? `◎ ${coins(r.prizes[i])}` : ''}</td></tr>`;
        }).join('')}</table>
      ${r.previous && r.previous.winners.length ? `<details class="race-prev"><summary>Last ${period === 'daily' ? 'day' : 'week'}'s winners</summary>
        <table class="list small">${r.previous.winners.map((w) => `<tr><td>${w.place}</td><td>${esc(w.name)}</td><td class="num">◎ ${coins(w.wagered)}</td><td class="num">◎ ${coins(w.prize)}</td></tr>`).join('')}</table></details>` : ''}
    </div>`;
  };
  const draw = () => {
    v.innerHTML = `<div class="card"><h1>Wager races</h1><p class="muted" style="margin:0">Every bet counts towards today's and this week's race. The biggest wagerers win the prize pool when the race ends (daily at 00:00 UTC, weekly on Monday 00:00 UTC). Blackjack counts 10%. Prizes are ${rwModeNote('cash')}.</p></div>
      ${st.enabled ? `<div class="race-grid">${board(st.daily, 'daily')}${board(st.weekly, 'weekly')}</div>` : '<div class="card"><p class="muted">Races are paused right now.</p></div>'}`;
  };
  draw();
  const timer = setInterval(async () => {
    if (!document.body.contains(v.firstElementChild) || !location.hash.startsWith('#/races')) { clearInterval(timer); return; }
    v.querySelectorAll('[data-ends]').forEach((el) => { el.textContent = rwFmtLeft(Number(el.dataset.ends) - Date.now()); });
  }, 1000);
  const refresh = setInterval(async () => {
    if (!location.hash.startsWith('#/races')) { clearInterval(refresh); return; }
    try { st = await api('/api/races'); draw(); } catch { /* try again next time */ }
  }, 30_000);
}

// ------------------------------------------------------------------ Admin: Promotions card
async function renderAdminRewards(el) {
  const d = await api('/api/admin/rewards');
  const input = (s, f) => {
    const id = `rws-${s.section}-${f.key}`;
    if (f.type === 'bool') return `<label class="rw-check"><input type="checkbox" id="${id}" data-k="${esc(f.key)}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label>`;
    const wide = ['coinsList', 'levelCoins', 'weights'].includes(f.type);
    return `<label class="${wide ? 'rw-wide' : ''}">${esc(f.label)}${f.type === 'coins' ? ' (Coins)' : ''}<input id="${id}" data-k="${esc(f.key)}" value="${esc(f.value)}" ${wide ? '' : 'type="number" step="any"'}></label>`;
  };
  el.innerHTML = `<div class="card"><h1>Promotions</h1>
    <p class="muted small">Changes apply at once and are saved in the database (they win over src/config.js). Every change is in the audit log. Alt-account guard (one claim per IP): <b>${d.ipGuard ? 'on' : 'off (play mode)'}</b>.</p>
    <div class="rw-admin-top">
      <form id="rwa-rain" class="rw-admin-box"><h2>Start a rain now</h2><div class="row"><label>Pot (Coins)<input id="rwa-pot" type="number" step="0.01" placeholder="default" style="width:130px"></label><button class="btn-primary">Make it rain</button></div></form>
      <form id="rwa-promo" class="rw-admin-box rw-admin-promo" autocomplete="off"><h2>New promo code</h2><div class="row">
        <label>Code<input id="rwp-code" placeholder="XMAS25" maxlength="32" style="width:130px;text-transform:uppercase"></label>
        <label>Coins<input id="rwp-amount" type="number" step="0.01" style="width:100px"></label>
        <label>Paid as<select id="rwp-mode"><option value="bonus">Bonus</option><option value="cash">Cash (3x)</option></select></label>
        <label>Wagering x<input id="rwp-mult" type="number" value="45" style="width:80px"></label>
        <label>Max uses<input id="rwp-max" type="number" placeholder="0 = no limit" style="width:110px"></label>
        <label>Min level<input id="rwp-level" type="number" value="0" style="width:80px"></label>
        <label>Expires<input id="rwp-exp" type="date"></label>
        <label class="rw-check"><input type="checkbox" id="rwp-dep" checked> Needs a deposit</label>
        <label class="rw-check"><input type="checkbox" id="rwp-kyc"> Needs KYC</label>
        <button class="btn-primary">Create</button></div></form>
    </div>
    ${d.promos.length ? `<table class="list small"><tr><th>Code</th><th>Amount</th><th>Paid as</th><th>Uses</th><th>Rules</th><th>Expires</th><th></th></tr>
      ${d.promos.map((p) => `<tr class="${p.active ? '' : 'muted'}"><td class="mono">${esc(p.code)}</td><td class="num">◎ ${coins(p.amount)}</td><td>${p.mode === 'bonus' ? `Bonus ${p.wager_multiplier}x` : 'Cash'}</td>
        <td class="num">${p.uses}${p.max_uses ? ` / ${p.max_uses}` : ''}</td><td>${[p.min_level ? `lvl ${p.min_level}+` : '', p.require_deposit ? 'deposit' : '', p.require_kyc ? 'KYC' : ''].filter(Boolean).join(', ') || '–'}</td>
        <td>${p.expires_at ? esc(new Date(p.expires_at).toISOString().slice(0, 10)) : 'never'}</td>
        <td><button data-promo="${p.id}" data-on="${p.active ? 0 : 1}">${p.active ? 'Turn off' : 'Turn on'}</button></td></tr>`).join('')}</table>` : '<p class="muted small">No promo codes yet.</p>'}
    <div class="rw-settings">${d.settings.map((s) => `<form class="rw-admin-box" data-section="${esc(s.section)}"><h2>${esc(s.title)}</h2><div class="rw-fields">${s.fields.map((f) => input(s, f)).join('')}</div><button class="btn-primary">Save</button></form>`).join('')}</div>
    <div class="grid2" style="margin-top:14px">
      <div><h2>Recent rains</h2>${d.rains.length ? `<table class="list small"><tr><th>#</th><th>Kind</th><th>Pot</th><th>Players</th><th>Status</th></tr>${d.rains.map((r) => `<tr><td>${r.id}</td><td>${esc(r.kind)}${r.started_by ? `<br><span class="muted">${esc(r.started_by)}</span>` : ''}</td><td class="num">◎ ${coins(r.house_pot + r.player_pot)}</td><td>${r.winners}</td><td>${esc(r.status)}</td></tr>`).join('')}</table>` : '<p class="muted small">None yet.</p>'}</div>
      <div><h2>Finished races</h2>${d.races.length ? `<table class="list small"><tr><th>Race</th><th>Winners</th><th>Paid</th></tr>${d.races.map((r) => `<tr><td class="mono">${esc(r.race)}</td><td>${r.winners.slice(0, 3).map((w) => esc(w.name)).join(', ') || '–'}</td><td class="num">◎ ${coins(r.winners.reduce((a, w) => a + w.prize, 0))}</td></tr>`).join('')}</table>` : '<p class="muted small">None yet.</p>'}</div>
    </div></div>`;

  $('#rwa-rain', el).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/admin/rain/start', { method: 'POST', body: { coins: $('#rwa-pot', el).value || undefined } });
    toast(`Rain started: ◎ ${coins(r.pot)}`); renderAdminRewards(el);
  }));
  $('#rwa-promo', el).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const p = await api('/api/admin/promos', { method: 'POST', body: {
      code: $('#rwp-code', el).value, amount: $('#rwp-amount', el).value, mode: $('#rwp-mode', el).value, wagerMultiplier: Number($('#rwp-mult', el).value),
      maxUses: $('#rwp-max', el).value === '' ? 0 : Number($('#rwp-max', el).value), minLevel: Number($('#rwp-level', el).value || 0),
      expiresAt: $('#rwp-exp', el).value || undefined, requireDeposit: $('#rwp-dep', el).checked, requireKyc: $('#rwp-kyc', el).checked,
    } });
    toast(`Code ${p.code} created`); renderAdminRewards(el);
  }));
  el.querySelectorAll('[data-promo]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api(`/api/admin/promos/${b.dataset.promo}/active`, { method: 'POST', body: { active: b.dataset.on === '1' } });
    renderAdminRewards(el);
  })));
  el.querySelectorAll('form[data-section]').forEach((f) => f.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const values = {};
    f.querySelectorAll('[data-k]').forEach((i) => { values[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value; });
    await api(`/api/admin/rewards/settings/${f.dataset.section}`, { method: 'POST', body: { values } });
    toast('Saved');
  })));
}
