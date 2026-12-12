// FeatureSpins: player levels, VIP tiers and rakeback. The balance in the top bar opens a small menu with your level,
// progress to the next one, claimable VIP rewards and rakeback. The Bonuses page lists every tier, its perks and rate.
// Uses app.js helpers ($, esc, api, coins, toast, state, setBalance...) at call time.

function vipTier(level) {
  const tiers = state.cfg?.vip?.tiers || [[0, 'Unranked', '#93a0b4']];
  let t = tiers[0];
  for (const x of tiers) if (level >= x[0]) t = x;
  return { name: t[1], color: t[2] };
}
// Small level badge, coloured by tier. Used in the top bar, chat and the profile.
function levelBadge(level, cls = '') {
  const n = Number(level) || 0;
  const t = vipTier(n);
  return `<span class="lvl ${cls}" style="--lc:${esc(t.color)}" title="Level ${n} · ${esc(t.name)}">${n}</span>`;
}

const fmtLeft = (ms) => {
  const h = Math.max(0, Math.floor(ms / 3_600_000));
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${Math.max(0, Math.floor(ms / 60_000) % 60)}m`;
};
const fmtShare = (n) => `${Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;

function levelProgressHtml(s) {
  const span = s.levelTo - s.levelFrom;
  const pct = Math.min(100, Math.max(0, (100 * (s.wagered - s.levelFrom)) / span));
  return `<div class="lvl-progress" style="--lc:${esc(s.tier.color)}"><i style="width:${pct.toFixed(1)}%"></i></div>
    <div class="lvl-progress-text"><span>◎ ${coins(s.wagered - s.levelFrom)} / ${coins(span)}</span><span>${pct.toFixed(0)}% to level ${s.level + 1}</span></div>`;
}

function rakebackHtml(s) {
  const r = s.rakeback;
  const canClaim = r.available >= r.minClaim;
  const next = r.next ? `Wager <b>◎ ${coins(r.next.at - r.weekWagered)}</b> more this week for ${fmtShare(r.next.share)}.` : 'You are on the top rakeback rate.';
  return `<div class="rb">
      <div class="rb-head"><span>Rakeback</span><span class="rb-rate">${fmtShare(r.share)} of house edge${r.boost ? ` <span class="rb-boost" title="${esc(s.tier.name)} tier boost">+${fmtShare(r.boost)}</span>` : ''}</span></div>
      <div class="rb-claim"><b><span class="coin-dot"></span>${coins(r.available)}</b>
        <button class="btn-primary rb-btn" ${canClaim ? '' : 'disabled'}>Claim</button></div>
      <div class="rb-note">About ◎ ${r.perHundred.toFixed(2)} back per ◎ 100 wagered. ${next}</div>
      <div class="rb-week"><span>This week <b>◎ ${coins(r.weekWagered)}</b></span><span>Resets in ${fmtLeft(r.weekEndsAt - Date.now())}</span></div>
    </div>`;
}

const tierPerks = (i) => { const p = state.cfg?.vip?.perks || []; return p[i] || p[p.length - 1] || { rakebackBoost: 0, levelUp: 0 }; };

// VIP rewards: paid at every level-up (and a bigger one at every new tier), claimed like rakeback.
function rewardsHtml(s) {
  const r = s.rewards;
  const canClaim = r.available >= r.minClaim;
  return `<div class="rb vr">
      <div class="rb-head"><span>VIP rewards</span><span class="rb-rate">${fmtShare(s.perks.levelUp)} of edge per level</span></div>
      <div class="rb-claim"><b><span class="coin-dot"></span>${coins(r.available)}</b>
        <button class="btn-primary vr-btn" ${canClaim ? '' : 'disabled'}>Claim</button></div>
      <div class="rb-note">Building up for level ${(s.level + 1).toLocaleString()}: <b>◎ ${coins(r.pendingLevel)}</b>${s.nextTier ? ` · ${esc(s.nextTier.name)} bonus: <b>◎ ${coins(r.pendingTier)}</b>` : ''}</div>
    </div>`;
}

async function claimRewards(btn, after) {
  btn.disabled = true;
  try {
    const r = await api('/api/vip/rewards/claim', { method: 'POST' });
    setBalance(r.balance);
    toast(`◎ ${coins(r.claimed)} VIP rewards added to your balance`);
  } catch (e) { toast(e.message, true); }
  after?.();
}

async function claimRakeback(btn, after) {
  btn.disabled = true;
  try {
    const r = await api('/api/vip/rakeback/claim', { method: 'POST' });
    setBalance(r.balance);
    toast(`◎ ${coins(r.claimed)} rakeback added to your balance`);
  } catch (e) { toast(e.message, true); }
  after?.();
}

// ------------------------------------------------------------------ Balance menu
const balanceMenu = { el: null, anchor: null };

function closeBalanceMenu() {
  balanceMenu.el?.remove();
  balanceMenu.el = null;
  $('#bal-btn')?.setAttribute('aria-expanded', 'false');
}

function placeBalanceMenu() {
  // Also runs on resize, which can fire while the page is still loading (before app.js defines $).
  const m = balanceMenu.el;
  if (!m) return;
  const a = $('#bal-btn');
  if (!a) return;
  const r = a.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.top = `${r.bottom + 8}px`;
  m.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
}

async function openBalanceMenu() {
  closeBalanceMenu();
  const m = document.createElement('div');
  m.className = 'bal-menu';
  m.setAttribute('role', 'dialog');
  m.setAttribute('aria-label', 'Level and rakeback');
  m.innerHTML = '<div class="muted small" style="padding:18px">Loading…</div>';
  document.body.appendChild(m);
  balanceMenu.el = m;
  $('#bal-btn')?.setAttribute('aria-expanded', 'true');
  placeBalanceMenu();
  let s;
  try { s = await api('/api/vip'); } catch (e) { m.innerHTML = `<div class="lose" style="padding:18px">${esc(e.message)}</div>`; return; }
  if (balanceMenu.el !== m) return;
  if (state.me && state.me.level?.level !== s.level) { state.me.level = { level: s.level, ...s.tier }; renderAccount(); }
  m.innerHTML = `
    <div class="bm-level">
      ${levelBadge(s.level, 'big')}
      <div style="min-width:0"><div class="bm-title">Level ${s.level.toLocaleString()} <span style="color:${esc(s.tier.color)}">${esc(s.tier.name)}</span></div>
        <div class="muted small">${s.nextTier ? `${esc(s.nextTier.name)} at level ${s.nextTier.level.toLocaleString()}` : 'Top tier reached'}</div></div>
    </div>
    ${levelProgressHtml(s)}
    <div class="bm-wager" data-wagering="compact"></div>
    ${rewardsHtml(s)}
    ${rakebackHtml(s)}
    <nav class="bm-links"><a href="#/wallet">Wallet</a><a href="#/bonuses">VIP</a><a href="#/affiliates">Affiliates</a><a href="#/profile">Profile</a></nav>`;
  m.querySelector('.vr-btn').addEventListener('click', (e) => claimRewards(e.currentTarget, () => { if (balanceMenu.el === m) openBalanceMenu(); }));
  m.querySelector('.rb-btn').addEventListener('click', (e) => claimRakeback(e.currentTarget, () => { if (balanceMenu.el === m) openBalanceMenu(); }));
  m.querySelectorAll('.bm-links a').forEach((a) => a.addEventListener('click', closeBalanceMenu));
  paintWagering();
  refreshWagering(0);
  placeBalanceMenu();
}

function toggleBalanceMenu() { balanceMenu.el ? closeBalanceMenu() : openBalanceMenu(); }

document.addEventListener('click', (e) => {
  if (!balanceMenu.el) return;
  if (balanceMenu.el.contains(e.target) || e.target.closest?.('#bal-btn')) return;
  closeBalanceMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeBalanceMenu(); });
addEventListener('resize', placeBalanceMenu);
addEventListener('hashchange', closeBalanceMenu);

// ------------------------------------------------------------------ Bonuses page card
const vipWhen = (iso) => new Date(String(iso).replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { day: 'numeric', month: 'short' });

async function renderVipCard(el) {
  const v = state.cfg.vip;
  const s = state.me ? await api('/api/vip').catch(() => null) : null;
  const myTier = s ? v.tiers.findIndex((t) => t[1] === s.tier.name) : -1;
  const tiers = v.tiers.map((t, i) => {
    const to = v.tiers[i + 1] ? v.tiers[i + 1][0] - 1 : null;
    const p = tierPerks(i);
    return `<tr class="${i === myTier ? 'mine' : ''}"><td>${levelBadge(t[0])} <b style="color:${esc(t[2])}">${esc(t[1])}</b></td><td>${t[0].toLocaleString()}${to === null ? '+' : to > t[0] ? `–${to.toLocaleString()}` : ''}</td><td>◎ ${coins(v.levelBase * t[0] * t[0])}</td>
      <td>${p.rakebackBoost ? `<span class="win">+${fmtShare(p.rakebackBoost)}</span>` : '<span class="muted">–</span>'}</td><td>${fmtShare(p.levelUp)}</td><td>${i ? fmtShare(v.tierUp) : '<span class="muted">–</span>'}</td></tr>`;
  }).join('');
  const rates = v.rakeback.map((r, i) => {
    const mine = s && s.rakeback.baseShare === r[1];
    const boost = s ? s.rakeback.boost : 0;
    return `<tr class="${mine ? 'mine' : ''}"><td>◎ ${coins(r[0])}${v.rakeback[i + 1] ? '' : '+'}</td><td>${fmtShare(r[1] + boost)}</td><td>◎ ${(0.06 * (r[1] + boost)).toFixed(2)}</td></tr>`;
  }).join('');
  const recent = s?.rewards.recent || [];
  el.innerHTML = `<div class="card vip-card">
    <h2>VIP levels, perks &amp; rakeback</h2>
    <p class="muted">Everyone starts at level 0. Every Coin you bet counts towards your level, and each level takes a little more wagering than the last (level 1 is ◎ ${coins(v.levelBase)}, level 100 is ◎ ${coins(v.levelBase * 10000)}). There's no top level. Higher tiers get a bigger rakeback share and bigger level-up rewards.</p>
    ${s ? `<div class="vip-me">${levelBadge(s.level, 'big')}<div style="flex:1;min-width:0"><div class="bm-title">Level ${s.level.toLocaleString()} <span style="color:${esc(s.tier.color)}">${esc(s.tier.name)}</span>
      <span class="vip-perk-chips">${s.perks.rakebackBoost ? `<span class="vip-chip">+${fmtShare(s.perks.rakebackBoost)} rakeback</span>` : ''}<span class="vip-chip">${fmtShare(s.perks.levelUp)} level-up</span></span></div>${levelProgressHtml(s)}</div></div>` : ''}
    <h3>Tiers and perks</h3>
    <div class="table-scroll"><table class="list vip-tiers"><tr><th>Tier</th><th>Levels</th><th>Total wagered</th><th>Rakeback boost</th><th>Level-up reward</th><th>Tier-up bonus</th></tr>${tiers}</table></div>
    <p class="muted small"><b>Level-up reward:</b> every time you reach a new level you get this share of the house edge on the bets you made since your last level-up. <b>Tier-up bonus:</b> reaching a new tier also pays ${fmtShare(v.tierUp)} of the edge on everything you bet in the tier before. <b>Rakeback boost:</b> added on top of your weekly rakeback share. Rewards are claimed from the balance at the top.</p>
    <div class="vip-cols">
      <div><h3>Rakeback</h3>
        <p class="muted small" style="margin-top:0">Part of the house edge on every bet comes back to you. The more you wager in a week, the bigger the share. Claim it any time from the balance at the top. Weeks reset Monday 00:00 UTC; rakeback you haven't claimed stays.</p>
        <table class="list"><tr><th>Wagered this week</th><th>Share of edge${s && s.rakeback.boost ? ` (${esc(s.tier.name)})` : ''}</th><th>Back per ◎ 100</th></tr>${rates}</table>
        <p class="muted small">Back per ◎ 100 is for 6% edge games (roulette, crash, dice, plinko, mines, limbo, towers, baccarat). Blackjack's edge is only about 0.6%, so it earns much less, and builds VIP rewards slower too.</p>
        ${s ? rakebackHtml(s) : ''}
      </div>
      <div><h3>VIP rewards</h3>
        ${s ? `${rewardsHtml(s)}
          <h4 class="vr-h">Recent rewards</h4>
          ${recent.length ? `<table class="list small"><tr><th>When</th><th>For</th><th>Amount</th></tr>${recent.map((r) => `<tr><td>${esc(vipWhen(r.at))}</td><td>${r.kind === 'tier' ? `Reaching <b>${esc(r.tier)}</b>` : `Level ${r.level.toLocaleString()}`}</td><td>◎ ${coins(r.amount)}</td></tr>`).join('')}</table>`
            : '<p class="muted small">Your first reward comes at level 1 (◎ ' + coins(v.levelBase) + ' wagered).</p>'}`
          : '<p class="muted small" style="margin-top:0"><a href="#/signup" style="color:var(--accent)">Sign up</a> to start levelling up.</p>'}
      </div>
    </div></div>`;
  el.querySelector('.rb-btn')?.addEventListener('click', (e) => claimRakeback(e.currentTarget, () => renderVipCard(el)));
  el.querySelector('.vr-btn')?.addEventListener('click', (e) => claimRewards(e.currentTarget, () => renderVipCard(el)));
}
