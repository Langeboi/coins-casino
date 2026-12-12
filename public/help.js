// FeatureSpins: Help page (searchable FAQ + support tickets) and the support queue in the admin area.
// Message text is always escaped (esc) before it goes into the page.

const TICKET_CATEGORIES = [['account', 'Account & login'], ['deposit', 'Deposits'], ['withdrawal', 'Withdrawals'], ['verification', 'Verification (KYC)'], ['bonus', 'Bonuses & wagering'], ['game', 'A game or bet'], ['fairness', 'Provably fair'], ['responsible', 'Limits & self-exclusion'], ['other', 'Something else']];
const categoryName = (c) => (TICKET_CATEGORIES.find(([k]) => k === c) || [c, c])[1];
const STATUS_BADGE = { open: ['Waiting for support', 'warn'], answered: ['Support replied', 'ok'], closed: ['Closed', ''] };
const statusBadge = (s) => `<span class="badge ${STATUS_BADGE[s]?.[1] || ''}">${STATUS_BADGE[s]?.[0] || esc(s)}</span>`;
// Keep line breaks in messages, nothing else.
const msgHtml = (s) => esc(s).replace(/\n/g, '<br>');

// FAQ entries pull numbers from the live config, so they stay right when settings change.
function faqSections() {
  const c = state.cfg, cpu = c.coinsPerUsd || 1;
  const usd = (cents) => `${coins(cents)} Coins (about $${(cents / 100 / cpu).toLocaleString(undefined, { maximumFractionDigits: 2 })})`;
  const wb = c.welcomeBonus || {}, dw = c.depositWagering || {};
  const coinsList = (c.currencies || []).map((x) => x.code || x).filter(Boolean).slice(0, 12).join(', ');
  return [
    ['Getting started', [
      ['What are Coins?', `Coins are the site's balance. ${cpu === 1 ? '1 Coin is worth about 1 USD' : `${cpu} Coins are worth about 1 USD`}. Deposits in crypto are turned into Coins at the current rate, and withdrawals turn Coins back into crypto.`],
      ['Who can play?', 'You must be 18 or older (or the legal age where you live). We check your age and identity before your first withdrawal.'],
      ['Is there a demo mode?', 'Sign up and look around for free. Every game shows its rules and payouts before you bet.'],
    ]],
    ['Deposits', [
      ['Which coins can I deposit?', coinsList ? `Currently: ${esc(coinsList)}. Pick a coin on the Wallet page to get your personal address.` : 'Open the Wallet page to see the coins we accept and get your personal address.'],
      ['How long does a deposit take?', 'Your deposit shows as confirming as soon as it reaches the blockchain, and is credited once the network has confirmed it. That is usually a few minutes; Bitcoin can take longer when the network is busy.'],
      ['Is there a minimum deposit?', `Yes, ${usd(c.deposits?.minCoins || 0)}. Smaller payments to your address may not be credited.`],
      ['I sent crypto but it has not arrived', 'Check that you sent the right coin on the right network to the address on your Wallet page. If it has more confirmations than needed and still isn\'t credited, open a ticket below with the transaction hash.'],
    ]],
    ['Withdrawals', [
      ['How do I withdraw?', `Go to Wallet → Withdraw, choose a coin, paste your address and the amount. The minimum is ${usd(c.withdrawals?.minCoins || 0)}.`],
      ['Why do I need to verify?', 'The law requires us to know who we pay out to. Upload your documents under Profile → Verification; we usually review them within a day.'],
      ['Is there a fee?', `Deposits need to be wagered ${dw.multiplier || 3}x before they are free to withdraw. Withdrawing earlier costs a ${dw.earlyWithdrawalFeePercent || 15}% fee on the part that hasn't been wagered. The Wallet page shows the exact fee before you confirm.`],
      ['How long does a withdrawal take?', 'Most withdrawals are reviewed and sent the same day. You can follow every step under Wallet → History.'],
    ]],
    ['Bonuses & wagering', [
      ['How does the welcome bonus work?', `Your first ${(wb.depositMatches || [wb.matchPercent]).length} deposits get a ${(wb.depositMatches || [wb.matchPercent]).join('% / ')}% match, up to ${usd(wb.maxBonus || 0)} each. Bonus money has to be wagered ${wb.wagerMultiplier || 0}x before it becomes withdrawable.`],
      ['Do all games count toward wagering?', 'Most games count in full. Blackjack counts for less because its house edge is very low. The Bonuses page shows the exact contribution of each game.'],
      ['What are levels and rakeback?', 'Every bet earns progress towards the next level, and a share of the house edge comes back to you as rakeback that you can claim from the balance menu.'],
    ]],
    ['Fair play', [
      ['How do I know the games are fair?', 'Every result comes from a server seed you get to see the hash of before you bet, plus a client seed you can choose. After you rotate seeds you can recompute every bet on the <a class="link" href="#/fairness">Fairness page</a>.'],
      ['Can I check a specific bet?', 'Yes. Open <a class="link" href="#/bets">My bets</a>, click Details on any bet and press Verify.'],
    ]],
    ['Account & safety', [
      ['How do I protect my account?', 'Turn on two-factor authentication under Profile → Account. We never ask for your password or 2FA code in chat or tickets.'],
      ['Can I limit how much I deposit?', 'Yes. Set daily, weekly or monthly limits under Profile → Responsible gambling. Lowering a limit is instant; raising it waits a cooling-off period.'],
      ['I need a break', 'You can take a break or self-exclude under Profile → Responsible gambling. Neither can be undone early. If gambling stops being fun, please talk to someone: organisations like BeGambleAware and Gamblers Anonymous are free and confidential.'],
      ['How do I change my name or address?', 'These are checked during verification, so open a ticket below and we\'ll help.'],
    ]],
  ];
}

async function viewHelp(v, sub) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const ticketId = sub && /^\d+$/.test(sub) ? sub : null;
  v.innerHTML = `
    <div class="page-head"><h1>Help & support</h1><p class="muted">Answers to common questions, and a direct line to our support team.</p></div>
    <div class="help-grid">
      <div class="help-faq">
        <label class="help-search"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="faqq" placeholder="Search help" aria-label="Search help" value="${esc(params.get('q') || '')}"></label>
        <div id="faq"></div>
      </div>
      <div class="help-side" id="helpside"></div>
    </div>`;
  const sections = faqSections();
  const drawFaq = () => {
    const q = $('#faqq').value.trim().toLowerCase();
    const strip = (h) => h.replace(/<[^>]+>/g, '').toLowerCase();
    const html = sections.map(([title, items]) => {
      const hits = items.filter(([qq, a]) => !q || qq.toLowerCase().includes(q) || strip(a).includes(q));
      return hits.length ? `<div class="card faq-sec"><h2>${esc(title)}</h2>${hits.map(([qq, a]) => `<details class="faq-item" ${q ? 'open' : ''}><summary>${esc(qq)}</summary><div class="faq-a">${a}</div></details>`).join('')}</div>` : '';
    }).join('');
    $('#faq').innerHTML = html || `<div class="card"><p class="muted">Nothing matches "${esc(q)}". Ask us directly: open a ticket and we'll answer.</p></div>`;
  };
  $('#faqq').addEventListener('input', drawFaq);
  drawFaq();
  await renderHelpSide($('#helpside'), ticketId, params.get('new') === '1');
}

async function renderHelpSide(el, ticketId, startNew) {
  if (!state.me) {
    el.innerHTML = `<div class="card"><h2>Contact support</h2><p class="muted">Log in to open a ticket and follow our replies.</p><a href="#/login"><button class="btn-primary">Log in</button></a></div>`;
    return;
  }
  if (ticketId) return renderTicket(el, ticketId);
  const tickets = await api('/api/support/tickets');
  const open = tickets.filter((t) => t.status !== 'closed').length;
  el.innerHTML = `
    <div class="card"><h2>Contact support</h2>
      <form id="tkf" class="tk-form ${startNew || !tickets.length ? '' : 'hidden'}">
        <label>Topic<select name="category">${TICKET_CATEGORIES.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
        <label>Subject<input name="subject" maxlength="120" required minlength="3" placeholder="e.g. Deposit not showing"></label>
        <label>Message<textarea name="message" rows="5" maxlength="4000" required minlength="10" placeholder="Tell us what happened. For deposits and withdrawals, include the transaction hash."></textarea></label>
        <p class="muted small">Never share your password or 2FA codes. Support will never ask for them.</p>
        <button class="btn-primary">Send to support</button>
      </form>
      <button type="button" class="btn-primary ${startNew || !tickets.length ? 'hidden' : ''}" id="tknew">New ticket</button>
      <p class="muted small" style="margin-top:10px">We usually answer within a few hours. ${open ? `You have ${open} open ${open === 1 ? 'ticket' : 'tickets'}.` : ''}</p>
    </div>
    ${tickets.length ? `<div class="card"><h2>My tickets</h2><div class="tk-list">${tickets.map((t) => `<a class="tk-row ${t.unread ? 'unread' : ''}" href="#/help/${t.id}">
      <div><b>${esc(t.subject)}</b>${t.unread ? ' <span class="nav-count">new</span>' : ''}<div class="muted small">#${t.id} · ${esc(categoryName(t.category))} · ${esc(fmtDate(t.updatedAt))}</div></div>${statusBadge(t.status)}</a>`).join('')}</div></div>` : ''}`;
  $('#tknew')?.addEventListener('click', () => { $('#tkf').classList.remove('hidden'); $('#tknew').classList.add('hidden'); $('#tkf [name=subject]').focus(); });
  $('#tkf').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const t = await api('/api/support/tickets', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    toast('Ticket sent. We\'ll reply here.');
    location.hash = `#/help/${t.id}`;
  }));
}

async function renderTicket(el, id) {
  const t = await api(`/api/support/tickets/${id}`);
  if (state.me?.supportUnread) refreshMe();
  el.innerHTML = `<div class="card tk-thread">
    <a class="link small" href="#/help">‹ All tickets</a>
    <div class="tk-head"><h2>${esc(t.subject)}</h2>${statusBadge(t.status)}</div>
    <div class="muted small">#${t.id} · ${esc(categoryName(t.category))} · opened ${esc(fmtDate(t.createdAt))}</div>
    <div class="tk-msgs" id="tkmsgs">${t.messages.map((m) => `<div class="tk-msg ${m.staff ? 'staff' : 'me'}"><div class="tk-meta"><b>${esc(m.staff ? m.name : 'You')}</b> · ${esc(fmtDate(m.at))}</div><div>${msgHtml(m.body)}</div></div>`).join('')}</div>
    <form id="tkr" class="tk-reply"><textarea name="message" rows="3" maxlength="4000" required placeholder="${t.status === 'closed' ? 'Write to reopen this ticket' : 'Write a reply'}"></textarea>
      <div class="row"><button class="btn-primary">Send</button>${t.status !== 'closed' ? '<button type="button" class="btn-ghost" id="tkclose">Close ticket</button>' : ''}</div></form>
  </div>`;
  const msgs = $('#tkmsgs');
  msgs.scrollTop = msgs.scrollHeight;
  $('#tkr').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    await api(`/api/support/tickets/${id}/reply`, { method: 'POST', body: { message: e.target.message.value } });
    renderTicket(el, id);
  }));
  $('#tkclose')?.addEventListener('click', guard(async () => { await api(`/api/support/tickets/${id}/close`, { method: 'POST' }); toast('Ticket closed'); renderTicket(el, id); }));
  // Live-ish: look for a staff reply every 15 s while this ticket is on screen.
  const seen = t.messages.length;
  clearInterval(renderTicket.poll);
  renderTicket.poll = setInterval(async () => {
    if (!document.body.contains(msgs)) return clearInterval(renderTicket.poll);
    if ($('#tkr textarea')?.value) return; // don't wipe a reply being typed
    const fresh = await api(`/api/support/tickets/${id}`).catch(() => null);
    if (fresh && fresh.messages.length !== seen) { sfx.play('notify'); renderTicket(el, id); }
  }, 15_000);
}

// ------------------------------------------------------------------ Admin: support queue
async function renderAdminSupport(el, view = 'open', openId = null) {
  const q = await api(`/api/admin/support?view=${view}`);
  el.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h1 style="margin:0">Support ${q.waiting ? `<span class="nav-count">${q.waiting} waiting</span>` : ''}</h1>
      <div class="dseg" id="asview">${[['open', 'Waiting'], ['answered', 'Answered'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => `<button type="button" data-v="${k}" class="${k === view ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    ${q.tickets.length ? `<div class="table-wrap"><table class="list as-list"><tr><th>#</th><th>Player</th><th>Subject</th><th>Topic</th><th>Updated</th><th>Status</th></tr>
      ${q.tickets.map((t) => `<tr data-t="${t.id}" class="as-row"><td>${t.id}</td><td>${esc(t.player.name)}<div class="muted small">${esc(t.player.email)}</div></td><td><b>${esc(t.subject)}</b><div class="muted small">${esc(t.last)}</div></td><td>${esc(categoryName(t.category))}</td><td style="white-space:nowrap">${esc(fmtDate(t.updatedAt))}</td><td>${statusBadge(t.status)}</td></tr>`).join('')}</table></div>`
    : `<p class="muted">${view === 'open' ? 'No tickets waiting. Nice.' : 'Nothing here.'}</p>`}
    <div id="asticket"></div></div>`;
  el.querySelectorAll('#asview [data-v]').forEach((b) => b.addEventListener('click', guard(() => renderAdminSupport(el, b.dataset.v))));
  el.querySelectorAll('[data-t]').forEach((r) => r.addEventListener('click', guard(() => adminTicket(el, view, r.dataset.t))));
  if (openId) await adminTicket(el, view, openId);
}

async function adminTicket(el, view, id) {
  const t = await api(`/api/admin/support/${id}`);
  const box = $('#asticket', el);
  el.querySelectorAll('[data-t]').forEach((r) => r.classList.toggle('on', r.dataset.t === String(id)));
  box.innerHTML = `<div class="as-ticket">
    <div class="tk-head"><h2>#${t.id} ${esc(t.subject)}</h2>${statusBadge(t.status)}</div>
    <div class="as-player muted small">${esc(t.player.name)} · ${esc(t.player.email)} · balance ◎ ${coins(t.player.balance)} · KYC ${esc(t.player.kyc)} · member since ${esc(fmtDay(t.player.memberSince))} · ${esc(categoryName(t.category))}</div>
    ${t.recentBets.length ? `<div class="muted small">Last bets: ${t.recentBets.map((b) => `${esc(gameName(b.game))} ${coins(b.amount)} → ${coins(b.payout)}`).join(' · ')}</div>` : ''}
    <div class="tk-msgs">${t.messages.map((m) => `<div class="tk-msg ${m.staff ? 'me' : 'staff'}"><div class="tk-meta"><b>${esc(m.name)}</b> · ${esc(fmtDate(m.at))}</div><div>${msgHtml(m.body)}</div></div>`).join('')}</div>
    <form id="asr" class="tk-reply"><textarea name="message" rows="4" maxlength="4000" required placeholder="Reply to the player. They see your first name and (support)."></textarea>
      <div class="row"><button class="btn-primary" data-close="0">Send reply</button><button class="btn-ghost" data-close="1">Send and close</button>
      ${t.status !== 'closed' ? '<button type="button" class="btn-ghost" id="asclose">Close without reply</button>' : '<button type="button" class="btn-ghost" id="asreopen">Reopen</button>'}</div></form></div>`;
  let close = false;
  box.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { close = b.dataset.close === '1'; }));
  $('#asr', box).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    await api(`/api/admin/support/${id}/reply`, { method: 'POST', body: { message: e.target.message.value, close } });
    toast(close ? 'Replied and closed' : 'Reply sent');
    await refreshMe();
    await renderAdminSupport(el, view, id);
  }));
  const setStatus = (status) => guard(async () => { await api(`/api/admin/support/${id}/status`, { method: 'POST', body: { status } }); await refreshMe(); await renderAdminSupport(el, view, id); });
  $('#asclose', box)?.addEventListener('click', setStatus('closed'));
  $('#asreopen', box)?.addEventListener('click', setStatus('open'));
  box.scrollIntoView({ block: 'nearest', behavior: prefs.reducedMotion() ? 'auto' : 'smooth' });
}
