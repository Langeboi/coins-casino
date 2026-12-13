// FeatureSpins: "My bets" page. Personal stats, a profit chart, per-game breakdown and the full bet history
// with filters. Every bet links to the fairness verifier. Uses app.js / account.js helpers at call time.

const BET_FILTERS = ['game', 'from', 'to', 'outcome', 'page'];
const CH_POS = '#338ced', CH_NEG = '#eb6263'; // same diverging pair as the admin stats charts

function betsQuery(p) {
  const q = new URLSearchParams();
  for (const k of BET_FILTERS) if (p[k]) q.set(k, p[k]);
  return q.toString();
}

// Day presets for the date filter (UTC days, like the server).
const isoDay = (d) => d.toISOString().slice(0, 10);
function rangePreset(key) {
  if (key === 'all') return { from: '', to: '' };
  const days = { '7d': 7, '30d': 30, '90d': 90 }[key];
  const to = new Date(), from = new Date(Date.now() - (days - 1) * 86_400_000);
  return { from: isoDay(from), to: isoDay(to) };
}

async function viewBets(v) {
  if (needLogin()) return;
  const params = Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] || ''));
  const filterQ = betsQuery({ ...params, page: '' });
  const [s, h] = await Promise.all([api(`/api/bets/stats?${filterQ}`), api(`/api/bets/history?${betsQuery(params)}&pageSize=20`)]);
  const t = s.totals;
  const go = (patch) => { location.hash = `#/bets?${betsQuery({ ...params, page: '', ...patch })}`; };
  const preset = !params.from && !params.to ? 'all' : ['7d', '30d', '90d'].find((k) => { const r = rangePreset(k); return r.from === params.from && r.to === params.to; }) || '';
  const tile = (label, value, sub = '') => `<div class="stat"><div class="muted">${label}</div><div class="stat-v">${value}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
  const games = Array.from(new Set([...(s.played || []), ...(params.game ? [params.game] : [])]));

  v.innerHTML = `
    <div class="page-head"><h1>My bets</h1><p class="muted">Your results, game by game. Every bet can be checked on the <a class="link" href="#/fairness">fairness page</a>.</p></div>
    <div class="card bh-filters">
      <label>Game<select id="bhgame"><option value="">All games</option>${games.map((g) => `<option value="${esc(g)}" ${g === params.game ? 'selected' : ''}>${esc(gameName(g))}</option>`).join('')}</select></label>
      <label>Result<select id="bhout"><option value="">Wins and losses</option><option value="win" ${params.outcome === 'win' ? 'selected' : ''}>Wins only</option><option value="loss" ${params.outcome === 'loss' ? 'selected' : ''}>Losses only</option><option value="push" ${params.outcome === 'push' ? 'selected' : ''}>Money back</option></select></label>
      <div class="bh-range"><span class="muted small">Period</span><div class="dseg" id="bhpreset">${[['7d', '7 days'], ['30d', '30 days'], ['90d', '90 days'], ['all', 'All time']].map(([k, l]) => `<button type="button" data-p="${k}" class="${k === preset ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <label>From<input type="date" id="bhfrom" value="${esc(params.from || '')}"></label>
      <label>To<input type="date" id="bhto" value="${esc(params.to || '')}"></label>
      ${filterQ ? '<button type="button" class="btn-ghost" id="bhclear">Clear</button>' : ''}
    </div>
    <div class="stats-grid bh-tiles">
      ${tile('Net profit', signed(t.net), `${t.bets.toLocaleString()} bets`)}
      ${tile('Wagered', `◎ ${coins(t.wagered)}`, `Paid out ◎ ${coins(t.paidOut)}`)}
      ${tile('Win rate', `${(t.winRate * 100).toFixed(1)}%`, `${t.wins.toLocaleString()} won · ${t.losses.toLocaleString()} lost`)}
      ${tile('Biggest win', t.biggestWin ? `◎ ${coins(t.biggestWin)}` : '–', t.bestMultiplier ? `Best multiplier ${t.bestMultiplier.toFixed(2)}x` : '')}
    </div>
    <div class="card"><div class="bh-chart-head"><h2>Profit over time</h2><div class="dseg" id="bhview"><button type="button" data-view="cum" class="on">Running total</button><button type="button" data-view="day">Per day</button></div></div>
      <div id="bhchart" class="bh-chart"></div></div>
    <div class="card"><h2>By game</h2>${s.games.length ? `<div class="table-wrap"><table class="list bh-games"><tr><th>Game</th><th>Bets</th><th>Wagered</th><th>Win rate</th><th>Biggest win</th><th>Net</th><th class="bh-barcol"></th></tr>
      ${(() => { const max = Math.max(1, ...s.games.map((g) => Math.abs(g.net))); return s.games.map((g) => `<tr><td><a class="link" href="#/bets?${betsQuery({ ...params, game: g.game, page: '' })}">${esc(gameName(g.game))}</a></td><td>${g.bets.toLocaleString()}</td><td>${coins(g.wagered)}</td><td>${(g.winRate * 100).toFixed(1)}%</td><td>${coins(g.biggestWin)}</td><td>${signed(g.net)}</td>
        <td class="bh-barcol"><div class="bh-bar"><span style="${g.net >= 0 ? 'left:50%' : `right:50%`};width:${(Math.abs(g.net) / max) * 50}%;background:${g.net >= 0 ? CH_POS : CH_NEG}"></span></div></td></tr>`).join(''); })()}</table></div>`
    : '<p class="muted">No bets match these filters.</p>'}</div>
    <div class="card"><h2>History <span class="muted small">${h.total.toLocaleString()} ${h.total === 1 ? 'bet' : 'bets'}</span></h2>
      ${h.bets.length ? `<div class="table-wrap"><table class="list bh-list"><tr><th>When</th><th>Game</th><th>Bet</th><th>Multiplier</th><th>Payout</th><th>Profit</th><th></th></tr>
        ${h.bets.map((b) => `<tr data-bet="${b.id}"><td style="white-space:nowrap">${esc(fmtDate(b.createdAt))}</td><td>${esc(gameName(b.game))}<div class="muted small">${esc(betSummary(b))}</div></td><td>${coins(b.amount)}</td><td class="num">${b.multiplier.toFixed(2)}x</td><td>${coins(b.payout)}</td><td>${signed(b.profit)}</td>
          <td><button type="button" class="chip" data-detail="${b.id}">Details</button></td></tr>`).join('')}</table></div>
        <div class="bh-pager"><button type="button" class="btn-ghost" id="bhprev" ${h.page <= 1 ? 'disabled' : ''}>‹ Newer</button><span class="muted">Page ${h.page} of ${h.pages}</span><button type="button" class="btn-ghost" id="bhnext" ${h.page >= h.pages ? 'disabled' : ''}>Older ›</button></div>`
    : '<p class="muted">No bets here yet.</p>'}</div>
    <div id="bhmodal"></div>`;

  $('#bhgame').addEventListener('change', (e) => go({ game: e.target.value }));
  $('#bhout').addEventListener('change', (e) => go({ outcome: e.target.value }));
  $('#bhfrom').addEventListener('change', (e) => go({ from: e.target.value }));
  $('#bhto').addEventListener('change', (e) => go({ to: e.target.value }));
  v.querySelectorAll('#bhpreset [data-p]').forEach((b) => b.addEventListener('click', () => go(rangePreset(b.dataset.p))));
  $('#bhclear')?.addEventListener('click', () => { location.hash = '#/bets'; });
  $('#bhprev')?.addEventListener('click', () => { location.hash = `#/bets?${betsQuery({ ...params, page: String(h.page - 1) })}`; });
  $('#bhnext')?.addEventListener('click', () => { location.hash = `#/bets?${betsQuery({ ...params, page: String(h.page + 1) })}`; });
  v.querySelectorAll('[data-detail]').forEach((b) => b.addEventListener('click', () => showBet(h.bets.find((x) => String(x.id) === b.dataset.detail))));

  let view = 'cum';
  const draw = () => profitChart($('#bhchart'), s.series, view);
  v.querySelectorAll('#bhview button').forEach((b) => b.addEventListener('click', () => {
    view = b.dataset.view;
    v.querySelectorAll('#bhview button').forEach((x) => x.classList.toggle('on', x === b));
    draw();
  }));
  draw();
  const ro = new ResizeObserver(() => { if (document.body.contains($('#bhchart'))) draw(); else ro.disconnect(); });
  ro.observe($('#bhchart'));
}

// One line per game describing what happened, from the stored result.
function betSummary(b) {
  const r = b.result || {};
  const has = (...k) => k.every((x) => r[x] !== undefined && r[x] !== null);
  switch (b.game) {
    case 'dice': return !has('roll') ? '' : `Rolled ${Number(r.roll).toFixed(2)} · ${r.direction} ${r.target}`;
    case 'plinko': return !has('slot') ? '' : `${r.mode === 'extreme' ? 'Extreme' : `${r.rows} rows, ${r.risk}`} · slot ${r.slot}`;
    case 'roulette': return !has('round', 'color') ? '' : `Round ${r.round} · bet ${r.bet}, landed ${r.color === 'dead' ? 'dark tile' : r.color} ${r.slot}${r.bonus ? ` · bonus round${r.bonus === 'admin' ? ' (admin-triggered)' : ''}` : ''}${r.jackpot ? ' · jackpot!' : ''}`;
    case 'crash': return !has('round', 'crashPoint') ? '' : `Round ${r.round} · ${r.cashedOutAt ? `cashed at ${Number(r.cashedOutAt).toFixed(2)}x` : 'no cash-out'} · crashed ${Number(r.crashPoint).toFixed(2)}x`;
    case 'baccarat': return r.winner ? `${r.winner === 'tie' ? 'Tie' : `${r.winner[0].toUpperCase()}${r.winner.slice(1)} won`} ${r.playerTotal}–${r.bankerTotal}` : '';
    case 'blackjack': return r.hands ? `${r.hands.length > 1 ? `${r.hands.length} hands` : 'One hand'}${r.dealer ? ` · dealer ${r.dealer.length} cards` : ''}` : '';
    case 'surge': return r.hands ? `${r.hands.length > 1 ? `${r.hands.length} hands` : 'One hand'} · surged ${Object.entries(r.surge || {}).map(([k, m]) => `${k} ${m}x`).join(', ') || 'none'}${r.carryIn ? ` · ${r.carryIn.mult}x charge used` : ''}${r.carryOut ? ` · won a ${r.carryOut.mult}x charge` : ''}${r.golden != null ? ' · golden card' : ''}` : '';
    case 'limbo': return !has('result') ? '' : `Result ${Number(r.result).toFixed(2)}x · target ${Number(r.target).toFixed(2)}x`;
    case 'mines': return !has('mines') ? '' : `${r.mines} ${r.mines === 1 ? 'mine' : 'mines'} · ${(r.picks || []).length} opened${r.outcome === 'bust' ? ' · hit a mine' : ''}`;
    case 'towers': return !has('difficulty') ? '' : `${r.difficulty[0].toUpperCase()}${r.difficulty.slice(1)} · ${(r.picks || []).length} rows${r.outcome === 'bust' ? ' · hit a skull' : ''}`;
    case 'mega': return !has('round', 'result') ? '' : `Round ${r.round} · bet ${r.bet}x, landed ${r.result === '0' ? 'dead' : `${r.result}x`}`;
    case 'coinflip': return !has('outcome') ? '' : `Game ${r.game} · picked ${r.side}, landed ${r.outcome}${r.vsBot ? ' · vs bot' : ''}`;
    case 'jackpot': return !has('round') ? '' : `Round ${r.round} · ${(r.chance * 100).toFixed(1)}% chance of ◎ ${coins(r.pot)}${r.winner ? ' · won' : ''}`;
    default: return '';
  }
}

function showBet(b) {
  if (!b) return;
  const f = b.fair;
  const verify = `#/fairness/verify?bet=${b.id}`;
  const box = $('#bhmodal');
  box.innerHTML = `<div class="bh-scrim" id="bhscrim"><div class="card bh-detail" role="dialog" aria-modal="true" aria-labelledby="bhdt">
    <div class="row" style="justify-content:space-between"><h2 id="bhdt" style="margin:0">${esc(gameName(b.game))} · bet #${b.id}</h2><button type="button" class="btn-ghost" id="bhclose" aria-label="Close">✕</button></div>
    <div class="muted small">${esc(fmtDate(b.createdAt))}</div>
    <div class="bh-detail-nums"><div><span class="muted small">Bet</span><b>${coins(b.amount)}</b></div><div><span class="muted small">Multiplier</span><b class="num">${b.multiplier.toFixed(2)}x</b></div><div><span class="muted small">Payout</span><b>${coins(b.payout)}</b></div><div><span class="muted small">Profit</span><b>${signed(b.profit)}</b></div></div>
    <p>${esc(betSummary(b))}</p>
    <div class="fv-kv"><span class="muted">${f.kind === 'round' ? 'Round seed' : 'Server seed'}</span><div class="mono small">${f.serverSeed ? esc(f.serverSeed) : `<span class="muted">Hidden until you rotate · hash</span> ${esc(f.serverSeedHash)}`}</div></div>
    <div class="fv-kv"><span class="muted">Client seed</span><div class="mono small">${esc(f.clientSeed)}</div></div>
    <div class="fv-kv"><span class="muted">${f.kind === 'round' ? 'Round' : 'Nonce'}</span><div class="mono small">${esc(f.nonce)}</div></div>
    <div class="row" style="margin-top:14px"><a href="${verify}"><button type="button" class="btn-primary">Verify this bet</button></a>${f.kind === 'player' && !f.revealed ? '<a href="#/fairness/seeds"><button type="button" class="btn-ghost">Rotate seeds</button></a>' : ''}</div>
  </div></div>`;
  const close = () => { box.innerHTML = ''; removeEventListener('keydown', esc_); };
  const esc_ = (e) => { if (e.key === 'Escape') close(); };
  addEventListener('keydown', esc_);
  $('#bhclose').addEventListener('click', close);
  $('#bhscrim').addEventListener('click', (e) => { if (e.target.id === 'bhscrim') close(); });
  $('#bhclose').focus();
}

// Running total (line + area) or per-day net (bars from zero). Blue above zero, red below. Hover shows the day.
function profitChart(el, series, view) {
  if (!series.length) { el.innerHTML = '<p class="muted bh-empty">No bets in this period.</p>'; return; }
  const W = Math.max(280, el.clientWidth), H = 240, pad = { l: 64, r: 12, t: 12, b: 28 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const vals = series.map((d) => (view === 'cum' ? d.cumulative : d.net));
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  if (lo === hi) { hi += 100; lo -= 100; }
  const span = hi - lo; lo -= span * 0.05; hi += span * 0.05;
  const n = series.length;
  const x = (i) => pad.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw);
  const y = (val) => pad.t + ((hi - val) / (hi - lo)) * ih;
  const ticks = bhTicks(lo, hi, 4);
  const short = (c) => { const a = Math.abs(c / 100); return (c < 0 ? '−' : '') + (a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : a.toFixed(a < 10 ? 2 : 0)); };
  const dayLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const xTicks = n <= 6 ? series.map((_, i) => i) : [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1];
  let marks = '';
  const zero = y(0);
  if (view === 'cum') {
    const pts = series.map((d, i) => [x(i), y(d.cumulative)]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    const area = `${line}L${pts[n - 1][0].toFixed(1)},${zero}L${pts[0][0].toFixed(1)},${zero}Z`;
    marks = `<defs><clipPath id="bhabove"><rect x="0" y="0" width="${W}" height="${zero}"/></clipPath><clipPath id="bhbelow"><rect x="0" y="${zero}" width="${W}" height="${H}"/></clipPath></defs>
      <path d="${area}" fill="${CH_POS}" opacity=".16" clip-path="url(#bhabove)"/><path d="${area}" fill="${CH_NEG}" opacity=".16" clip-path="url(#bhbelow)"/>
      <path d="${line}" fill="none" stroke="${CH_POS}" stroke-width="2" clip-path="url(#bhabove)" stroke-linejoin="round"/><path d="${line}" fill="none" stroke="${CH_NEG}" stroke-width="2" clip-path="url(#bhbelow)" stroke-linejoin="round"/>
      ${n === 1 ? `<circle cx="${pts[0][0]}" cy="${pts[0][1]}" r="4" fill="${series[0].cumulative >= 0 ? CH_POS : CH_NEG}"/>` : ''}`;
  } else {
    const bw = Math.max(2, Math.min(28, (iw / n) * 0.7));
    marks = series.map((d, i) => {
      const top = Math.min(y(d.net), zero), h = Math.max(1, Math.abs(y(d.net) - zero));
      return `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="${Math.min(4, bw / 2)}" fill="${d.net >= 0 ? CH_POS : CH_NEG}"/>`;
    }).join('');
  }
  el.innerHTML = `<svg class="bh-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${view === 'cum' ? 'Running profit' : 'Profit per day'} chart, ${n} days">
    ${ticks.map((tv) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(tv)}" y2="${y(tv)}" stroke="var(--line)" ${tv === 0 ? '' : 'stroke-dasharray="2 4"'}/><text x="${pad.l - 8}" y="${y(tv) + 4}" text-anchor="end" class="bh-axis">${short(tv)}</text>`).join('')}
    <line x1="${pad.l}" x2="${W - pad.r}" y1="${zero}" y2="${zero}" stroke="var(--muted)" stroke-opacity=".5"/>
    ${marks}
    ${xTicks.map((i) => `<text x="${x(i)}" y="${H - 8}" text-anchor="${n > 1 && i === 0 ? 'start' : n > 1 && i === n - 1 ? 'end' : 'middle'}" class="bh-axis">${dayLabel(series[i].day)}</text>`).join('')}
    <line id="bhcross" y1="${pad.t}" y2="${pad.t + ih}" stroke="var(--muted)" stroke-dasharray="3 3" visibility="hidden"/>
    <circle id="bhdot" r="5" fill="var(--panel)" stroke-width="2" visibility="hidden"/>
    <rect x="${pad.l}" y="${pad.t}" width="${iw}" height="${ih}" fill="transparent" id="bhhit"/>
  </svg><div class="bh-tip hidden" id="bhtip"></div>`;
  const tip = $('#bhtip'), cross = $('#bhcross'), dot = $('#bhdot');
  const hit = $('#bhhit');
  hit.addEventListener('mousemove', (e) => {
    const r = hit.getBoundingClientRect();
    const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
    const d = series[i], val = view === 'cum' ? d.cumulative : d.net;
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(val)); dot.setAttribute('stroke', val >= 0 ? CH_POS : CH_NEG); dot.setAttribute('visibility', 'visible');
    tip.innerHTML = `<b>${esc(dayLabel(d.day))}</b><div>Day: ${signed(d.net)}</div><div>Running: ${signed(d.cumulative)}</div><div class="muted">${d.bets} bets · ◎ ${coins(d.wagered)} wagered</div>`;
    tip.classList.remove('hidden');
    const left = Math.min(W - 180, Math.max(0, x(i) + 12));
    tip.style.left = `${left}px`; tip.style.top = `${Math.max(0, y(val) - 30)}px`;
  });
  hit.addEventListener('mouseleave', () => { tip.classList.add('hidden'); cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); });
}

function bhTicks(lo, hi, count) {
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || raw;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) out.push(Math.round(v));
  if (!out.includes(0) && lo < 0 && hi > 0) out.push(0);
  return out;
}
