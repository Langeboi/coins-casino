// FeatureSpins: referral / affiliate page (#/affiliates). Your link and code, what your referrals have wagered,
// commission to claim, and a box to add a referrer's code if you joined without one.
// Uses app.js helpers ($, esc, api, coins, toast, guard, state, setBalance) and copyText from wallet.js at call time.

const REF_KEY = 'fs-ref';
const REF_RE = /^[A-Za-z0-9_-]{4,16}$/;

// Called once on load: /?ref=CODE is remembered for the signup form, then removed from the address bar.
function captureReferral() {
  const params = new URLSearchParams(location.search);
  const code = params.get('ref');
  if (!code) return false;
  if (REF_RE.test(code)) localStorage.setItem(REF_KEY, code);
  params.delete('ref');
  history.replaceState(null, '', location.pathname + (params.toString() ? `?${params}` : '') + location.hash);
  return REF_RE.test(code);
}
const savedReferral = () => localStorage.getItem(REF_KEY) || '';
const forgetReferral = () => localStorage.removeItem(REF_KEY);

const fmtAgo = (iso) => {
  if (!iso) return '–';
  const ms = Date.now() - Date.parse(String(iso).replace(' ', 'T') + 'Z');
  const d = Math.floor(ms / 86_400_000);
  if (d >= 1) return `${d}d ago`;
  const h = Math.floor(ms / 3_600_000);
  return h >= 1 ? `${h}h ago` : 'just now';
};

function affiliateRulesHtml(pct, perHundred, lateDays) {
  return `<h3>How it works</h3>
    <ol class="rules">
      <li>Share your link. Anyone who signs up through it (or enters your code within ${lateDays} days of joining, before their first deposit) is your referral for life.</li>
      <li>You earn <b>${pct}% of the house edge</b> on every bet they place, win or lose. On roulette, crash, dice, plinko and baccarat (6% edge) that is <b>◎ ${perHundred.toFixed(2)} for every ◎ 100</b> they wager. Blackjack's edge is about 0.5%, so it pays much less.</li>
      <li>Commission builds up live and can be claimed to your balance any time. It is normal Coins, with no extra wagering.</li>
      <li>Your referrals get the same deposit bonuses, rakeback and VIP rewards as everyone else. Nothing is taken from them.</li>
      <li>You can't refer yourself. Codes are refused for your own account, for accounts that share an address or IP with yours, and duplicate or colluding accounts can lose their commission.</li>
    </ol>`;
}

async function viewAffiliates(v) {
  const cfg = state.cfg.referrals || { commission: 10, lateLinkDays: 7 };
  const perHundred = 0.06 * cfg.commission;
  if (!state.me) {
    v.innerHTML = `<div class="card aff-hero"><h1>Affiliates</h1>
      <p class="muted">Invite friends and earn <b>${cfg.commission}% of the house edge</b> on every bet they make, for as long as they play.</p>
      <a href="#/signup"><button class="btn-primary">Sign up to get your link</button></a>
      ${affiliateRulesHtml(cfg.commission, perHundred, cfg.lateLinkDays)}</div>`;
    return;
  }
  const s = await api('/api/affiliate');
  const link = `${location.origin}/?ref=${encodeURIComponent(s.code)}`;
  const tile = (label, value, sub = '') => `<div class="stat"><div class="muted">${label}</div><div class="stat-v">${value}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
  const canClaim = s.available >= s.minClaim;
  v.innerHTML = `
    <div class="card aff-hero">
      <div class="aff-top">
        <div><h1>Affiliates</h1>
          <p class="muted" style="margin:0">Earn <b>${s.commission}% of the house edge</b> on every bet your referrals make, for life. That's ◎ ${s.perHundred.toFixed(2)} per ◎ 100 they wager on 6% games.</p></div>
        <div class="aff-claim">
          <div class="muted small">Commission to claim</div>
          <div class="aff-claim-v"><span class="coin-dot"></span>${coins(s.available)}</div>
          <button class="btn-primary" id="aff-claim" ${canClaim ? '' : 'disabled'}>Claim</button>
        </div>
      </div>
      <div class="aff-link">
        <label>Your referral link<div class="addr-row"><input id="aff-url" readonly value="${esc(link)}"><button class="btn-primary" id="aff-copy">Copy</button></div></label>
        <form id="aff-code-f" class="aff-code"><label>Code<div class="addr-row"><input id="aff-code" name="code" value="${esc(s.code)}" maxlength="16" pattern="[A-Za-z0-9_\\-]{4,16}" spellcheck="false" autocomplete="off"><button class="btn-ghost">Save</button></div></label></form>
      </div>
      <p class="muted small" style="margin:8px 0 0">Changing your code changes your link. People who already joined stay your referrals.</p>
    </div>

    <div class="stats-grid aff-stats">
      ${tile('Referrals', s.referrals.toLocaleString(), `${s.depositors.toLocaleString()} deposited`)}
      ${tile('Active', s.active.toLocaleString(), 'bet in the last 30 days')}
      ${tile('Wagered by referrals', `◎ ${coins(s.wagered)}`)}
      ${tile('Total earned', `◎ ${coins(s.earned)}`, `◎ ${coins(s.claimed)} claimed`)}
    </div>

    <div class="card"><h2>Your referrals</h2>${s.list.length ? `<div class="table-scroll"><table class="list aff-table"><tr><th>Player</th><th>Joined</th><th>Deposited</th><th>Last bet</th><th>Wagered</th><th>Your commission</th></tr>
      ${s.list.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(fmtDay(r.joined))}</td><td>${r.deposited ? '<span class="badge ok">Yes</span>' : '<span class="muted">Not yet</span>'}</td><td>${esc(fmtAgo(r.lastBet))}</td><td>◎ ${coins(r.wagered)}</td><td class="win">◎ ${coins(r.commission)}</td></tr>`).join('')}</table></div>`
      : '<p class="muted">No referrals yet. Share your link and they show up here as soon as they sign up.</p>'}</div>

    ${s.referredBy ? `<div class="card"><h2>Your referrer</h2><p class="muted" style="margin:0">You joined through <b>${esc(s.referredBy.name)}</b>'s link.</p></div>`
      : s.canAddCode ? `<div class="card"><h2>Got a code?</h2><p class="muted">If a friend invited you, enter their code. This works for ${s.lateLinkDays} days after you join, until your first deposit.</p>
        <form id="aff-ref-f" class="row"><input name="code" placeholder="Friend's code" maxlength="16" style="width:200px" spellcheck="false" autocomplete="off"><button class="btn-primary">Add code</button></form></div>` : ''}

    <div class="card">${affiliateRulesHtml(s.commission, s.perHundred, s.lateLinkDays)}</div>`;

  $('#aff-copy').addEventListener('click', (e) => copyText(link, e.currentTarget)); // wallet.js
  $('#aff-claim').addEventListener('click', guard(async (e) => {
    e.currentTarget.disabled = true;
    const r = await api('/api/affiliate/claim', { method: 'POST' });
    setBalance(r.balance);
    toast(`◎ ${coins(r.claimed)} commission added to your balance`);
    viewAffiliates(v);
  }));
  $('#aff-code-f').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const code = $('#aff-code').value.trim();
    if (code === s.code) return;
    await api('/api/affiliate/code', { method: 'POST', body: { code } });
    toast('Code saved. Your link has changed.');
    viewAffiliates(v);
  }));
  $('#aff-ref-f')?.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/affiliate/referrer', { method: 'POST', body: { code: new FormData(e.target).get('code') } });
    forgetReferral();
    toast(`Done. You were referred by ${r.referrer}.`);
    viewAffiliates(v);
  }));
}
