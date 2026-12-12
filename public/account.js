// FeatureSpins: profile page (overview, account, verification, responsible gambling, fairness) and bonuses page.
// Loaded before app.js; uses its helpers ($, esc, api, coins, toast, guard, state, refreshMe...) at call time.

const GAME_NAMES = { roulette: 'Roulette', crash: 'Crash', blackjack: 'Blackjack', baccarat: 'Baccarat', plinko: 'Plinko', dice: 'Dice', mines: 'Mines', limbo: 'Limbo', towers: 'Towers', coinflip: 'Coinflip', jackpot: 'Jackpot', jamboree: 'Jelly Jamboree', cascade: 'Cosmic Cascade', carnival: 'Midnight Carnival' };
const gameName = (g) => GAME_NAMES[g] || (g ? g[0].toUpperCase() + g.slice(1) : '');
const fmtDate = (s) => (s ? new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z').toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtDay = (s) => (s ? new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
const signed = (cents) => `<span class="${cents >= 0 ? 'pos' : 'neg'}">${cents >= 0 ? '+' : '−'}${coins(Math.abs(cents))}</span>`;

function avatarHtml(avatar, size = 32) {
  const style = `width:${size}px;height:${size}px;font-size:${Math.round(size * 0.5)}px`;
  if (avatar && avatar.type === 'image') return `<span class="avatar" style="${style}"><img src="${esc(avatar.url)}" alt=""></span>`;
  const [icon, bg] = (state.cfg.avatars || {})[avatar?.preset] || ['◎', '#f5b301'];
  return `<span class="avatar" style="${style};background:${esc(bg)}">${esc(icon)}</span>`;
}

// ------------------------------------------------------------------ Profile
const PROFILE_TABS = [
  ['overview', 'Overview & stats'],
  ['account', 'Account'],
  ['verification', 'Verification'],
  ['limits', 'Responsible gambling'],
  ['fair', 'Provably fair'],
];

async function viewProfile(v, tab) {
  if (needLogin()) return;
  if (!PROFILE_TABS.some(([k]) => k === tab)) tab = 'overview';
  const m = state.me;
  const kycBadge = { none: ['Not verified', ''], pending: ['Verification pending', 'warn'], approved: ['Verified', 'ok'], retry: ['More info needed', 'warn'], rejected: ['Verification rejected', 'bad'] }[m.kycStatus] || ['', ''];
  v.innerHTML = `
    <div class="card profile-head">
      <a href="#/profile/account" title="Change avatar">${avatarHtml(m.avatar, 72)}</a>
      <div style="flex:1;min-width:0">
        <h1 style="margin:0 0 4px;display:flex;align-items:center;gap:10px">${esc(m.firstName)} ${esc(m.lastName)} ${levelBadge(m.level?.level, 'big')}</h1>
        <div class="muted">${m.level ? `<a href="#/bonuses" style="color:${esc(m.level.color)};font-weight:700">Level ${m.level.level.toLocaleString()} · ${esc(m.level.name)}</a> · ` : ''}Member since ${esc(fmtDay(m.memberSince))} · <span class="badge ${kycBadge[1]}">${kycBadge[0]}</span>
          ${m.exclusion ? ` · <span class="badge bad">${m.exclusion.kind === 'break' ? 'On a break' : 'Self-excluded'} until ${esc(fmtDate(m.exclusion.until))}</span>` : ''}</div>
      </div>
      <div class="profile-balance"><span class="muted">Balance</span><b><span style="color:var(--accent)">◎</span> ${coins(m.balance)}</b></div>
    </div>
    <nav class="subtabs">${PROFILE_TABS.map(([k, label]) => `<a href="#/profile/${k}" class="${k === tab ? 'active' : ''}">${label}</a>`).join('')}</nav>
    <div id="ptab"></div>`;
  const el = $('#ptab');
  await ({ overview: profileOverview, account: profileAccount, verification: profileVerification, limits: profileLimits, fair: profileFair })[tab](el, v);
}
const reloadProfile = (tab) => async () => { await refreshMe(); await viewProfile($('#view'), tab); };

async function profileOverview(el) {
  const [s, bets, vs, af] = await Promise.all([api('/api/profile/stats'), api('/api/bets'), api('/api/vip').catch(() => null), api('/api/affiliate').catch(() => null)]);
  const tile = (label, value, sub = '') => `<div class="stat"><div class="muted">${label}</div><div class="stat-v">${value}</div>${sub ? `<div class="muted small">${sub}</div>` : ''}</div>`;
  el.innerHTML = `
    <div class="stats-grid">
      ${tile('Total wagered', `◎ ${coins(s.wagered)}`, `${s.bets.toLocaleString()} bets`)}
      ${tile('Net profit', signed(s.net), `Paid out ◎ ${coins(s.paidOut)}`)}
      ${tile('Win rate', `${(s.winRate * 100).toFixed(1)}%`, `${s.wins.toLocaleString()} winning bets`)}
      ${tile('Biggest win', s.biggestWin ? `◎ ${coins(s.biggestWin.profit)}` : '–', s.biggestWin ? `${gameName(s.biggestWin.game)} · ${fmtDay(s.biggestWin.at)}` : 'No wins yet')}
      ${tile('Best multiplier', s.bestMultiplier ? `${s.bestMultiplier.multiplier.toFixed(2)}x` : '–', s.bestMultiplier ? `${gameName(s.bestMultiplier.game)} · ◎ ${coins(s.bestMultiplier.amount)} bet` : '')}
      ${tile('Favourite game', s.favoriteGame ? gameName(s.favoriteGame) : '–', s.favoriteGame ? 'by amount wagered' : '')}
      ${tile('Deposited', `◎ ${coins(s.deposits.total)}`, `${s.deposits.n} ${s.deposits.n === 1 ? 'deposit' : 'deposits'}`)}
      ${tile('Withdrawn', `◎ ${coins(s.withdrawals.total)}`, `${s.withdrawals.n} ${s.withdrawals.n === 1 ? 'withdrawal' : 'withdrawals'}`)}
      ${tile('Bonuses received', `◎ ${coins(s.bonusesReceived)}`, '<a href="#/bonuses" style="color:var(--accent)">See bonuses</a>')}
      ${vs ? tile('VIP tier', `<span style="color:${esc(vs.tier.color)}">${esc(vs.tier.name)}</span>`, `${vs.perks.rakebackBoost ? `+${vs.perks.rakebackBoost}% rakeback · ` : ''}${vs.perks.levelUp}% level-up rewards${vs.nextTier ? ` · ${esc(vs.nextTier.name)} at level ${vs.nextTier.level.toLocaleString()}` : ''}`) : ''}
      ${vs ? tile('Rakeback &amp; VIP rewards', `◎ ${coins(vs.rakeback.claimed + vs.rewards.claimed)}`, `claimed · ◎ ${coins(vs.rakeback.available + vs.rewards.available)} ready in the balance menu`) : ''}
      ${af ? tile('Affiliate commission', `◎ ${coins(af.earned)}`, `${af.referrals.toLocaleString()} ${af.referrals === 1 ? 'referral' : 'referrals'} · <a href="#/affiliates" style="color:var(--accent)">Affiliates</a>`) : ''}
    </div>
    <div class="card"><h2>By game</h2>${s.games.length ? `<table class="list"><tr><th>Game</th><th>Bets</th><th>Wagered</th><th>Win rate</th><th>Biggest win</th><th>Net</th></tr>
      ${s.games.map((g) => `<tr><td>${esc(gameName(g.game))}</td><td>${g.bets}</td><td>${coins(g.wagered)}</td><td>${((g.wins / g.bets) * 100).toFixed(1)}%</td><td>${coins(g.biggestWin)}</td><td>${signed(g.net)}</td></tr>`).join('')}</table>`
      : '<p class="muted">No bets yet. Your stats show up here once you play.</p>'}</div>
    <div class="card"><h2>Recent bets</h2>${bets.length ? `<table class="list"><tr><th>When</th><th>Game</th><th>Bet</th><th>Payout</th><th>Profit</th></tr>
      ${bets.slice(0, 15).map((b) => `<tr><td style="white-space:nowrap">${esc(fmtDate(b.created_at))}</td><td>${esc(gameName(b.game))}</td><td>${coins(b.amount)}</td><td>${coins(b.payout)}</td><td>${signed(b.payout - b.amount)}</td></tr>`).join('')}</table>`
      : '<p class="muted">Nothing yet.</p>'}</div>`;
}

async function profileAccount(el) {
  const sec = await api('/api/profile/security');
  const m = state.me;
  const presets = Object.keys(state.cfg.avatars || {});
  const current = m.avatar?.type === 'preset' ? m.avatar.preset : null;
  el.innerHTML = `
    <div class="card"><h2>Avatar</h2>
      <div class="avatar-grid">${presets.map((p) => `<button class="avatar-pick ${p === current ? 'active' : ''}" data-preset="${esc(p)}" title="${esc(p)}">${avatarHtml({ type: 'preset', preset: p }, 44)}</button>`).join('')}</div>
      <div class="row" style="margin-top:14px">
        <label>Or upload your own (JPG or PNG, max ${(256).toLocaleString()} KB)<input id="avf" type="file" accept="image/jpeg,image/png"></label>
        <button id="avup">Upload</button>
      </div></div>
    <div class="grid2">
      <div class="card"><h2>Personal details</h2>
        <dl class="details">
          <dt>Name</dt><dd>${esc(m.firstName)} ${esc(m.lastName)}</dd>
          <dt>Email</dt><dd>${esc(m.email)}</dd>
          <dt>Date of birth</dt><dd>${esc(m.dateOfBirth)}</dd>
          <dt>Address</dt><dd>${esc(m.address.line1)}, ${esc(m.address.postalCode)} ${esc(m.address.city)}, ${esc(m.address.country)}</dd>
        </dl>
        <p class="muted small">Name, date of birth and address are checked during verification, so contact support to change them.</p>
        <div class="row"><label style="flex:1">Phone<input id="phone" value="${esc(m.phone || '')}" placeholder="+45 12 34 56 78" autocomplete="tel"></label><button id="phsave">Save</button></div>
      </div>
      <div class="card"><h2>Password & security</h2>
        <form id="pwf" style="display:grid;gap:10px">
          <label>Current password<input name="currentPassword" type="password" required autocomplete="current-password"></label>
          <label>New password (8+ characters)<input name="newPassword" type="password" minlength="8" required autocomplete="new-password"></label>
          <button class="btn-primary">Change password</button>
        </form>
        <p class="muted" style="margin-top:16px">You're signed in on ${sec.activeSessions} ${sec.activeSessions === 1 ? 'device' : 'devices'}.</p>
        <div class="row"><button class="btn-ghost" id="logoutOthers" ${sec.activeSessions > 1 ? '' : 'disabled'}>Log out other devices</button><button class="btn-ghost" id="logout">Log out</button></div>
      </div>
    </div>
    <div class="card"><h2>Two-factor authentication: ${m.twoFactor ? 'On ✓' : 'Off'}</h2>
      ${m.twoFactor
    ? `<p class="muted">Logging in asks for a code from your authenticator app.</p>${m.isAdmin ? '' : `<div class="row"><label>Password<input id="tfpw" type="password" autocomplete="current-password"></label><label>Code<input id="tfoff" inputmode="numeric" maxlength="6"></label><button id="tfdisable">Turn off</button></div>`}`
    : `<p class="muted">Protect your account with an authenticator app (Google Authenticator, Authy, 1Password...).${m.isAdmin ? ' <b>Required for the admin area.</b>' : ''}</p><button id="tfsetup">Set up 2FA</button><div id="tfbox"></div>`}
    </div>`;
  el.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api('/api/profile/avatar/preset', { method: 'POST', body: { preset: b.dataset.preset } });
    toast('Avatar updated'); await reloadProfile('account')();
  })));
  $('#avup').addEventListener('click', guard(async () => {
    const file = $('#avf').files[0];
    if (!file) throw new Error('Choose an image');
    const form = new FormData(); form.append('file', file);
    await api('/api/profile/avatar', { method: 'POST', form });
    toast('Avatar updated'); await reloadProfile('account')();
  }));
  $('#phsave').addEventListener('click', guard(async () => { await api('/api/profile/details', { method: 'POST', body: { phone: $('#phone').value } }); toast('Saved'); await refreshMe(); }));
  $('#pwf').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    await api('/api/profile/password', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    toast('Password changed. Other devices were logged out.'); await reloadProfile('account')();
  }));
  $('#logoutOthers').addEventListener('click', guard(async () => { await api('/api/profile/logout-others', { method: 'POST' }); toast('Other devices logged out'); await reloadProfile('account')(); }));
  $('#logout').addEventListener('click', guard(async () => { await api('/api/logout', { method: 'POST' }); state.me = null; renderAccount(); location.hash = '#/'; }));
  const tfs = $('#tfsetup');
  if (tfs) tfs.addEventListener('click', guard(async () => {
    const r = await api('/api/account/2fa/setup', { method: 'POST' });
    $('#tfbox').innerHTML = `<p>Add this key to your authenticator app (choose "enter a setup key", time-based):</p>
      <p class="mono" style="font-size:18px;letter-spacing:2px">${esc(r.secret.replace(/(.{4})/g, '$1 ').trim())}</p>
      <p class="muted">On a phone you can also tap: <a style="color:var(--accent)" href="${esc(r.otpauthUrl)}">open in authenticator</a></p>
      <div class="row"><label>Code from the app<input id="tfcode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button class="btn-primary" id="tfenable">Turn on</button></div>`;
    $('#tfenable').addEventListener('click', guard(async () => {
      await api('/api/account/2fa/enable', { method: 'POST', body: { code: $('#tfcode').value.trim() } });
      toast('2FA is on. Other devices were logged out.'); await reloadProfile('account')();
    }));
  }));
  const tfd = $('#tfdisable');
  if (tfd) tfd.addEventListener('click', guard(async () => {
    await api('/api/account/2fa/disable', { method: 'POST', body: { password: $('#tfpw').value, code: $('#tfoff').value.trim() } });
    toast('2FA is off'); await reloadProfile('account')();
  }));
}

async function profileVerification(el) {
  const k = await api('/api/kyc');
  const kycText = { none: 'Not started', pending: 'Submitted, waiting for review', approved: 'Verified ✓', retry: 'More information needed', rejected: 'Rejected' }[k.status];
  const canEdit = ['none', 'retry'].includes(k.status);
  const docRows = k.documents.map((d) => `<tr><td>${esc(k.docTypes[d.doc_type])}</td><td>${esc(d.original_name)}</td><td>${(d.size / 1024).toFixed(0)} KB</td><td>${canEdit ? `<button class="btn-ghost" data-del="${d.id}">Remove</button>` : ''}</td></tr>`).join('');
  el.innerHTML = `
    <div class="card"><h2>Identity verification (KYC): ${kycText}</h2>
      ${k.note ? `<p class="lose">Note from our team: ${esc(k.note)}</p>` : ''}
      <p class="muted">Needed before withdrawals. Required: ${k.required.map((t) => esc(k.docTypes[t])).join('; ')}. JPG, PNG or PDF up to 10 MB.</p>
      ${docRows ? `<table class="list">${docRows}</table>` : ''}
      ${canEdit ? `<div class="row" style="margin-top:12px">
        <label>Document<select id="kt">${Object.entries(k.docTypes).map(([key, label]) => `<option value="${key}">${esc(label)}</option>`).join('')}</select></label>
        <label>File<input id="kf" type="file" accept="image/jpeg,image/png,application/pdf"></label>
        <button id="kup">Upload</button>
        <button class="btn-primary" id="ksub">Submit for review</button></div>` : ''}
    </div>`;
  el.querySelectorAll('[data-del]').forEach((btn) => btn.addEventListener('click', guard(async () => { await api(`/api/kyc/documents/${btn.dataset.del}`, { method: 'DELETE' }); await reloadProfile('verification')(); })));
  if (canEdit) {
    $('#kup').addEventListener('click', guard(async () => {
      const file = $('#kf').files[0];
      if (!file) throw new Error('Choose a file');
      const form = new FormData(); form.append('docType', $('#kt').value); form.append('file', file);
      await api('/api/kyc/documents', { method: 'POST', form }); toast('Uploaded'); await reloadProfile('verification')();
    }));
    $('#ksub').addEventListener('click', guard(async () => { await api('/api/kyc/submit', { method: 'POST' }); toast('Submitted for review'); await reloadProfile('verification')(); }));
  }
}

const LENGTH_LABELS = { '24h': '24 hours', '7d': '7 days', '30d': '30 days', '6m': '6 months', '1y': '1 year', '5y': '5 years' };
const PERIOD_LABELS = { day: 'Daily', week: 'Weekly', month: 'Monthly' };

async function profileLimits(el) {
  const s = await api('/api/limits');
  const delay = s.options.limitIncreaseDelayHours;
  const ex = s.exclusion;
  el.innerHTML = `
    <div class="card"><h2>Deposit limits</h2>
      <p class="muted">Cap how much you can deposit in a rolling day, week or month. Lowering a limit works straight away. Raising or removing one takes effect after ${delay} hours.</p>
      <table class="list limits"><tr><th>Period</th><th>Limit</th><th>Used</th><th>Left</th><th>Change</th></tr>
      ${s.depositLimits.map((l) => `<tr>
        <td>${PERIOD_LABELS[l.period]}</td>
        <td>${l.limit === null ? '<span class="muted">No limit</span>' : `◎ ${coins(l.limit)}`}
          ${l.pending ? `<div class="small warn-text">Changes to ${l.pending.limit === null ? 'no limit' : `◎ ${coins(l.pending.limit)}`} on ${esc(fmtDate(l.pending.from))} <button class="link" data-cancel="${l.period}">Cancel</button></div>` : ''}</td>
        <td>◎ ${coins(l.used)}</td>
        <td>${l.remaining === null ? '–' : `◎ ${coins(l.remaining)}`}</td>
        <td><div class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" min="1" step="1" placeholder="Coins" data-lim="${l.period}" style="width:110px">
          <button data-set="${l.period}">Set</button>${l.limit !== null ? `<button class="btn-ghost" data-remove="${l.period}">Remove</button>` : ''}</div></td>
      </tr>`).join('')}</table>
    </div>
    ${ex ? `<div class="card rg-active"><h2>${ex.kind === 'break' ? 'You are taking a break' : 'You are self-excluded'}</h2>
      <p>Until <b>${esc(fmtDate(ex.until))}</b> you can't place bets or deposit. You can still log in and withdraw your balance. This can't be shortened.</p></div>` : ''}
    <div class="grid2">
      <div class="card"><h2>Take a break</h2>
        <p class="muted">Step away for a while. No bets or deposits until the break ends. Withdrawals still work. A break can't be cancelled early.</p>
        <div class="row">${s.options.breaks.map((k) => `<button data-ex="break" data-len="${k}">${LENGTH_LABELS[k] || k}</button>`).join('')}</div>
      </div>
      <div class="card"><h2>Self-exclusion</h2>
        <p class="muted">For a longer stop if gambling is becoming a problem. Your account is locked for play and deposits for the whole period and can't be reopened early.</p>
        <div class="row">${s.options.selfExclusions.map((k) => `<button class="btn-red" data-ex="self_exclusion" data-len="${k}">${LENGTH_LABELS[k] || k}</button>`).join('')}</div>
      </div>
    </div>
    <div id="exconfirm"></div>
    <div class="card"><h2>Need to talk to someone?</h2>
      <p class="muted">If gambling stops being fun, free and confidential help is available:
        <a href="https://www.begambleaware.org/" target="_blank" rel="noopener" style="color:var(--accent)">BeGambleAware</a>,
        <a href="https://www.gamblersanonymous.org/" target="_blank" rel="noopener" style="color:var(--accent)">Gamblers Anonymous</a>,
        <a href="https://www.gamcare.org.uk/" target="_blank" rel="noopener" style="color:var(--accent)">GamCare</a>.</p>
    </div>`;
  const reload = reloadProfile('limits');
  el.querySelectorAll('[data-set]').forEach((b) => b.addEventListener('click', guard(async () => {
    const val = el.querySelector(`[data-lim="${b.dataset.set}"]`).value;
    if (!val) throw new Error('Enter a limit in Coins');
    const r = await api('/api/limits/deposit', { method: 'POST', body: { period: b.dataset.set, limit: val } });
    toast(r.applied ? 'Limit set' : `Higher limit takes effect ${fmtDate(r.from)}`); await reload();
  })));
  el.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', guard(async () => {
    const r = await api('/api/limits/deposit', { method: 'POST', body: { period: b.dataset.remove, limit: null } });
    toast(r.applied ? 'Limit removed' : `Limit will be removed ${fmtDate(r.from)}`); await reload();
  })));
  el.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', guard(async () => {
    await api('/api/limits/deposit/cancel', { method: 'POST', body: { period: b.dataset.cancel } }); toast('Pending change cancelled'); await reload();
  })));
  el.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => {
    const kind = b.dataset.ex, len = b.dataset.len;
    const what = kind === 'break' ? `take a break for ${LENGTH_LABELS[len]}` : `self-exclude for ${LENGTH_LABELS[len]}`;
    $('#exconfirm').innerHTML = `<div class="card rg-active"><h2>Are you sure?</h2>
      <p>You're about to ${what}. You won't be able to bet or deposit until it ends, and it can't be undone.</p>
      <div class="row"><button class="btn-red" id="exyes">Yes, ${esc(what)}</button><button class="btn-ghost" id="exno">Cancel</button></div></div>`;
    $('#exconfirm').scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('#exno').addEventListener('click', () => { $('#exconfirm').innerHTML = ''; });
    $('#exyes').addEventListener('click', guard(async () => {
      await api('/api/limits/exclusion', { method: 'POST', body: { kind, length: len, confirm: true } });
      toast('Done. Take care of yourself.'); await reload();
    }));
  }));
}

async function profileFair(el) {
  const f = await api('/api/fair');
  el.innerHTML = `<div class="card"><h2>Provably fair</h2>
      <p class="muted">Every result is HMAC-SHA256(serverSeed, "clientSeed:nonce:round"). You see the hash of the server seed before you bet; rotating reveals it so you can check every past bet.</p>
      <p>Server seed hash: <span class="mono">${esc(f.serverSeedHash)}</span></p>
      <p>Client seed: <span class="mono">${esc(f.clientSeed)}</span> · Next nonce: ${f.nonce}</p>
      <div class="row"><label>New client seed<input id="cs" placeholder="optional"></label><button id="rot">Rotate seeds</button></div>
      <div id="revealed"></div></div>`;
  $('#rot').addEventListener('click', guard(async () => {
    const cs = $('#cs').value.trim();
    const r = await api('/api/fair/rotate', { method: 'POST', body: cs ? { clientSeed: cs } : {} });
    await profileFair(el);
    $('#revealed').innerHTML = `<p>Previous server seed: <span class="mono">${esc(r.revealed.serverSeed)}</span><br>Client seed: <span class="mono">${esc(r.revealed.clientSeed)}</span> · nonces 0-${r.revealed.lastNonce}</p>`;
  }));
}

// ------------------------------------------------------------------ Bonuses
const ORDINAL = ['1st', '2nd', '3rd', '4th', '5th'];
async function viewBonuses(v) {
  const o = state.cfg.welcomeBonus, dw = state.cfg.depositWagering;
  const matches = o.depositMatches || [o.matchPercent];
  const offersCfg = matches.map((m, i) => ({ deposit: i + 1, kind: ['welcome', 'deposit_2', 'deposit_3'][i] || `deposit_${i + 1}`, matchPercent: m }));
  const b = state.me ? await api('/api/bonus') : { welcome: null, active: null, history: [], offer: o, offers: offersCfg, next: offersCfg[0] };
  if (state.me) { state.me.bonus = b.active; }
  const a = b.active;
  const offerState = (of) => {
    if (!state.me) return null;
    const h = b.history.find((x) => x.kind === of.kind);
    if (h) return h.status === 'active' ? ['Wagering', 'warn'] : h.status === 'completed' ? ['Completed', 'ok'] : ['Forfeited', ''];
    if (!b.next || of.deposit < b.next.deposit) return ['Not claimed', ''];
    if (of.deposit === b.next.deposit) return b.welcome === 'opted_out' ? ['Turned off', 'warn'] : ['Your next deposit', 'ok'];
    return ['Coming up', ''];
  };
  const exampleDeposit = 600_00;
  const exBonus = Math.min(Math.floor((exampleDeposit * matches[0]) / 100), o.maxBonus);

  v.innerHTML = `
    <div class="card"><h1>Bonuses</h1><p class="muted" style="margin:0">Deposit bonuses, your wagering progress, levels and the rules that apply.</p></div>
    ${state.me && (a || state.me.wagering?.remaining > 0) ? `<div class="card bonus-active ${a ? '' : 'dep-only'}">
      <div class="card-head"><h2 style="margin:0">Your wagering</h2><span class="live-dot">Live</span></div>
      ${a ? `<p class="muted small" style="margin:4px 0 14px">Withdrawals are locked until your bonus wagering is complete or you forfeit the bonus. Max bet ◎ ${coins(o.maxBetWhileActive)} while a bonus is active.</p>`
        : `<p class="muted small" style="margin:4px 0 14px">Deposits need to be wagered ${dw.multiplier}x before they can be withdrawn without a fee.</p>`}
      <div data-wagering="full"></div>
      ${a && a.bonuses.length > 1 ? `<table class="list small" style="margin-top:14px"><tr><th>Bonus</th><th>Amount</th><th>Wagered</th></tr>${a.bonuses.map((x) => `<tr><td>${esc(x.name)}</td><td>◎ ${coins(x.amount)}</td><td>◎ ${coins(x.wagered)} / ${coins(x.wagerRequired)}</td></tr>`).join('')}</table><p class="muted small">Bets clear the oldest bonus first.</p>` : ''}
      ${a ? `<div class="row" style="margin-top:14px"><button class="btn-ghost" id="forfeit">Forfeit bonus${a.bonuses.length > 1 ? 'es' : ''}</button>
        <span class="muted small" style="align-self:center">Forfeiting removes ◎ ${coins(a.amount)} in bonus money (or what's left, if your balance is lower) and unlocks withdrawals right away.</span></div>` : ''}
    </div>` : ''}

    <div class="card offer">
      <div class="card-head"><div><h2 style="margin:0">Deposit bonuses</h2>
        <div class="muted">Your first ${matches.length} deposits each get a bonus, up to ◎ ${coins(o.maxBonus)} each · min. deposit ◎ ${coins(o.minDeposit)} · ${o.wagerMultiplier}x wagering</div></div>
        ${b.welcome === 'opted_out' ? '<button class="btn-primary" id="optin">Turn deposit bonuses on</button>' : ''}
      </div>
      <div class="offer-grid">${(b.offers || offersCfg).map((of) => {
        const st = offerState(of);
        const isNext = state.me && b.next && of.deposit === b.next.deposit && b.welcome === 'eligible';
        return `<div class="offer-tile ${isNext ? 'next' : ''} ${st && ['Completed', 'Forfeited', 'Not claimed', 'Wagering'].includes(st[0]) ? 'used' : ''}">
          <div class="offer-tile-top"><span class="offer-n">${ORDINAL[of.deposit - 1]} deposit</span>${st ? `<span class="badge ${st[1]}">${st[0]}</span>` : ''}</div>
          <div class="offer-pct">${of.matchPercent}%</div>
          <div class="muted small">match up to ◎ ${coins(o.maxBonus)}</div>
          <div class="offer-ex small">Full ◎ ${coins(o.maxBonus)} bonus from a ◎ ${coins(Math.ceil((o.maxBonus * 100) / of.matchPercent))} deposit</div>
        </div>`;
      }).join('')}</div>
      ${b.welcome === 'eligible' ? '<div class="row" style="margin-top:14px"><a href="#/wallet"><button class="btn-primary">Deposit now</button></a><button class="btn-ghost" id="optout">I don\'t want deposit bonuses</button></div>' : ''}
      ${!state.me ? '<div class="row" style="margin-top:14px"><a href="#/signup"><button class="btn-primary">Sign up to claim</button></a></div>' : ''}

      <h3>Try it</h3>
      <div class="row calc">
        <label>Deposit<select id="calcn" style="width:150px">${matches.map((m, i) => `<option value="${m}" ${b.next && b.next.deposit === i + 1 ? 'selected' : ''}>${ORDINAL[i]} deposit (${m}%)</option>`).join('')}</select></label>
        <label>Amount (Coins)<input id="calcdep" type="number" min="0" step="1" value="${exampleDeposit / 100}" style="width:130px"></label>
        <div><div class="muted small">Bonus</div><b id="calcbonus"></b></div>
        <div><div class="muted small">You start with</div><b id="calctotal"></b></div>
        <div><div class="muted small">To wager</div><b id="calcwager"></b></div>
      </div>
      <p class="muted small" id="calcnote"></p>

      <h3>How bonus wagering works</h3>
      <p class="muted">The bonus is added to your balance straight away and you can play with it. Before you can withdraw, the total of your bets must reach
        <b>${o.wagerMultiplier} times the bonus amount</b>. Every bet counts, win or lose. For example, a ◎ ${coins(exampleDeposit)} first deposit gives a ◎ ${coins(exBonus)} bonus,
        so you need to place ◎ ${coins(exBonus * o.wagerMultiplier)} in bets. Your progress bar is under your balance at the top and fills up as you play.</p>

      <h3>Rules and requirements</h3>
      <ol class="rules">
        <li>Your ${matches.map((m, i) => `${ORDINAL[i]} deposit gets ${m}%`).join(', ')}, each up to a maximum of ◎ ${coins(o.maxBonus)}. One set per person.</li>
        <li>Each bonus applies to that deposit number only. A deposit under ◎ ${coins(o.minDeposit)}, or made with bonuses turned off, doesn't get its bonus, and it can't be claimed later.</li>
        <li>Wagering requirement: ${o.wagerMultiplier}x the bonus amount must be bet before you can withdraw.</li>
        <li>If you deposit again before a bonus is wagered, both bonuses run together: their requirements add up and your bets clear the oldest one first.</li>
        <li>Roulette, crash, dice, plinko, mines, limbo, towers and baccarat count 100% of each stake. Coinflip and Jackpot can't be played while a bonus is active. Blackjack counts 10%, because its house edge is much lower.</li>
        <li>Maximum bet while a bonus is active is ◎ ${coins(o.maxBetWhileActive)} per bet. Betting red and black in the same roulette round isn't allowed.</li>
        <li><b>Withdrawals are locked while a bonus is active.</b> When wagering is complete the bonus becomes normal Coins and everything can be withdrawn.</li>
        <li>You can forfeit an active bonus at any time. This removes the bonus amount from your balance (or your whole balance if it is lower) and unlocks withdrawals. Wagering already done is not refunded.</li>
        <li>You can turn deposit bonuses on or off from this page at any time before your ${ORDINAL[matches.length - 1]} deposit.</li>
        <li>Identity verification (KYC) is still needed before any withdrawal. Bonuses gained through duplicate accounts, abuse of game rules or collusion can be removed.</li>
      </ol>
    </div>

    <div class="card offer">
      <h2 style="margin-top:0">Deposit wagering (${dw.multiplier}x)</h2>
      <p class="muted">Every deposit has to be wagered <b>${dw.multiplier} times</b> before it can be withdrawn for free. This applies to all deposits, with or without a bonus, and every game counts its full stake.
        If you withdraw before that, <b>${dw.earlyWithdrawalFeePercent}% of the part that hasn't been wagered through yet</b> is kept as a fee. You always see the exact fee before you confirm a withdrawal.</p>
      <p class="muted">Example: you deposit ◎ 1,200.00 and need to wager ◎ 3,600.00. After ◎ 1,800.00 in bets, ◎ 600.00 is still un-wagered. Withdrawing ◎ 960.00 then costs ${dw.earlyWithdrawalFeePercent}% of ◎ 600.00 = ◎ ${coins((600_00 * dw.earlyWithdrawalFeePercent) / 100)} and you receive ◎ ${coins(960_00 - (600_00 * dw.earlyWithdrawalFeePercent) / 100)}. Winnings beyond your deposit are never charged.</p>
    </div>

    <div id="vip-card"></div>

    ${state.me ? `<div class="card bonus-history"><h2>Bonus history</h2>${b.history.length ? `<table class="list"><tr><th>Date</th><th>Bonus</th><th>Amount</th><th>Wagered</th><th>Status</th></tr>
      ${b.history.map((h) => `<tr><td>${esc(fmtDate(h.created_at))}</td><td>${esc(h.name || h.kind)}</td><td>${coins(h.amount)}</td>
        <td>${coins(h.wagered)} / ${coins(h.wager_required)}</td><td><span class="badge ${h.status === 'completed' ? 'ok' : h.status === 'active' ? 'warn' : ''}">${esc(h.status)}</span></td></tr>`).join('')}</table>`
      : '<p class="muted">No bonuses yet.</p>'}</div>` : ''}`;

  paintWagering();
  refreshWagering(0);
  const calc = () => {
    const pct = Number($('#calcn').value);
    const dep = Math.max(0, Math.round(Number($('#calcdep').value) * 100) || 0);
    const ok = dep >= o.minDeposit;
    const bonusAmt = ok ? Math.min(Math.floor((dep * pct) / 100), o.maxBonus) : 0;
    $('#calcbonus').textContent = `◎ ${coins(bonusAmt)}`;
    $('#calctotal').textContent = `◎ ${coins(dep + bonusAmt)}`;
    $('#calcwager').textContent = `◎ ${coins(bonusAmt * o.wagerMultiplier)}`;
    $('#calcnote').textContent = !ok ? `Deposit at least ${coins(o.minDeposit)} Coins to qualify.`
      : (dep * pct) / 100 > o.maxBonus ? `The bonus is capped at ${coins(o.maxBonus)} Coins, so depositing more than ${coins((o.maxBonus * 100) / pct)} doesn't raise it.` : '';
  };
  $('#calcdep').addEventListener('input', calc);
  $('#calcn').addEventListener('change', calc);
  calc();
  const ff = $('#forfeit');
  if (ff) ff.addEventListener('click', guard(async () => {
    if (ff.dataset.sure !== '1') { ff.dataset.sure = '1'; ff.textContent = 'Click again to forfeit'; ff.classList.add('btn-red'); return; }
    const r = await api('/api/bonus/forfeit', { method: 'POST' });
    toast(`Bonus forfeited. ${coins(r.removed)} Coins removed.`); await refreshMe(); viewBonuses(v);
  }));
  renderVipCard($('#vip-card')).catch(() => {});
  const setOpt = (optIn) => guard(async () => { await api('/api/bonus/welcome', { method: 'POST', body: { optIn } }); toast(optIn ? 'Deposit bonuses turned on' : 'Deposit bonuses turned off'); viewBonuses(v); });
  if ($('#optout')) $('#optout').addEventListener('click', setOpt(false));
  if ($('#optin')) $('#optin').addEventListener('click', setOpt(true));
}
