// Live chat panel. Everything a player typed is inserted with textContent, never innerHTML.
// v2 key: the chat now starts hidden for everyone until they open it.
const CHAT_KEY = 'chat-open-v2';

// While the chat is off (config.chat.enabled, CHAT=1 on the server) the panel is a "Coming soon" card and the
// rain strip just says the forecast is sunny. The top-bar button still opens and closes it.
function startChatSoon() {
  const panel = document.createElement('aside');
  panel.className = 'chat chat-soon';
  panel.innerHTML = `
    <div class="chat-head"><b>Chat</b><button class="chat-close" title="Hide chat" aria-label="Hide chat">×</button></div>
    <div class="chat-rain idle sunny"><span class="cr-ico" aria-hidden="true">☀️</span><div class="cr-body"><b>Forecast shows sunny days</b><span>No rain in sight</span></div></div>
    <div class="chat-soon-body">
      <svg viewBox="0 0 48 48" width="44" height="44" aria-hidden="true"><path d="M10 12h28a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H22l-8 6v-6h-4a4 4 0 0 1-4-4V16a4 4 0 0 1 4-4z" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/><circle cx="17" cy="23" r="2" fill="currentColor"/><circle cx="24" cy="23" r="2" fill="currentColor"/><circle cx="31" cy="23" r="2" fill="currentColor"/></svg>
      <b>Coming soon</b>
      <span>Live chat is on its way. Check back later.</span>
    </div>`;
  document.body.appendChild(panel);
  const setOpen = (open) => { document.body.classList.toggle('chat-open', open); localStorage.setItem(CHAT_KEY, open ? '1' : '0'); };
  if (innerWidth >= 1280) setOpen(localStorage.getItem(CHAT_KEY) === '1'); else document.body.classList.remove('chat-open');
  $('#chat-toggle').addEventListener('click', () => setOpen(!document.body.classList.contains('chat-open')));
  $('.chat-close', panel).addEventListener('click', () => setOpen(false));
  document.body.addEventListener('click', (e) => { if (e.target === document.body && innerWidth <= 900 && document.body.classList.contains('chat-open')) setOpen(false); });
  startChat.refresh = () => {};
}

function startChat() {
  if (!state.cfg.chat?.enabled) return startChatSoon();
  const panel = document.createElement('aside');
  panel.className = 'chat';
  panel.innerHTML = `
    <div class="chat-head"><b>Chat</b><span class="chat-online"><i></i><span id="chat-online">0</span> online</span><button class="chat-close" title="Hide chat" aria-label="Hide chat">×</button></div>
    <div id="chat-rain"></div>
    <form class="chat-tip chat-rain-form hidden" id="chat-rain-form" autocomplete="off">
      <div class="chat-tip-head">Make it rain<button type="button" class="chat-tip-x" aria-label="Cancel">×</button></div>
      <div class="chat-tip-row"><input id="chat-rain-amount" type="number" step="0.01" placeholder="Coins" inputmode="decimal"><button class="btn-green" type="submit">Add to rain</button></div>
    </form>
    <div class="chat-list" id="chat-list" aria-live="polite"></div>
    <button class="chat-jump hidden" id="chat-jump">New messages ↓</button>
    <form class="chat-tip hidden" id="chat-tip" autocomplete="off">
      <div class="chat-tip-head">Tip <b id="chat-tip-name"></b><button type="button" class="chat-tip-x" aria-label="Cancel tip">×</button></div>
      <div class="chat-tip-row"><input id="chat-tip-amount" type="number" min="${(state.cfg.tips?.minCoins || 100) / 100}" step="0.01" placeholder="Coins" inputmode="decimal"><button class="btn-green" type="submit">Send tip</button></div>
    </form>
    <form class="chat-form" id="chat-form" autocomplete="off">
      <input id="chat-input" maxlength="${state.cfg.chat?.maxLength || 200}" placeholder="Say something…">
      <button class="btn-primary" type="submit">Send</button>
    </form>
    <div class="chat-login hidden" id="chat-login"><a href="#/login">Log in</a> or <a href="#/signup">sign up</a> to chat</div>`;
  document.body.appendChild(panel);
  // The chat button lives in the top bar (index.html).
  const toggle = $('#chat-toggle');

  const list = $('#chat-list', panel), input = $('#chat-input', panel), jump = $('#chat-jump', panel);
  const local = { version: null, lastId: 0, ids: new Set() };

  const setOpen = (open) => {
    document.body.classList.toggle('chat-open', open);
    toggle.classList.toggle('on', open);
    toggle.setAttribute('aria-pressed', open ? 'true' : 'false');
    localStorage.setItem(CHAT_KEY, open ? '1' : '0');
    if (open) scrollDown();
  };
  const saved = localStorage.getItem(CHAT_KEY);
  // Below 1280px the panel floats over the page, so it always starts closed there.
  if (innerWidth < 1280) document.body.classList.remove('chat-open');
  else setOpen(saved === '1');
  toggle.addEventListener('click', () => setOpen(!document.body.classList.contains('chat-open')));
  $('.chat-close', panel).addEventListener('click', () => setOpen(false));
  // Tablets: tapping the dimmed page beside the chat drawer closes it (the dim layer is body::after).
  document.body.addEventListener('click', (e) => { if (e.target === document.body && innerWidth <= 900 && document.body.classList.contains('chat-open')) setOpen(false); });

  const nearBottom = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  function scrollDown() { list.scrollTop = list.scrollHeight; jump.classList.add('hidden'); }
  jump.addEventListener('click', scrollDown);
  list.addEventListener('scroll', () => { if (nearBottom()) jump.classList.add('hidden'); });

  function row(m) {
    const el = document.createElement('div');
    el.className = `chat-msg ${m.kind}`;
    el.dataset.id = m.id;
    if (m.kind === 'system') {
      el.textContent = m.text;
      return el;
    }
    const av = document.createElement('span');
    av.innerHTML = avatarHtml({ type: 'preset', preset: m.avatar }, 26); // preset ids only, escaped by avatarHtml
    const body = document.createElement('div');
    body.className = 'chat-body';
    const name = document.createElement('div');
    name.className = 'chat-name';
    if (m.kind === 'user' && state.cfg.tips?.enabled) {
      // Click a player's name to tip them. The server finds the player from the message id.
      const who = document.createElement('button');
      who.type = 'button';
      who.className = 'chat-who';
      who.title = `Tip ${m.name}`;
      who.textContent = m.name;
      who.addEventListener('click', () => openTip({ messageId: m.id, name: m.name }));
      name.appendChild(who);
    } else name.textContent = m.name;
    if (m.level !== undefined) name.insertAdjacentHTML('afterbegin', `${levelBadge(m.level)} `); // number only, escaped by levelBadge
    if (m.staff) name.insertAdjacentHTML('beforeend', ' <span class="chat-tag staff">STAFF</span>');
    // Bots are always marked. To change how they look, this is the only place.
    if (m.kind === 'bot') name.insertAdjacentHTML('beforeend', ' <span class="chat-tag bot">BOT</span>');
    const time = document.createElement('time');
    time.textContent = new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    name.appendChild(time);
    const text = document.createElement('div');
    text.className = 'chat-text';
    text.textContent = m.text;
    body.append(name, text);
    el.append(av.firstElementChild || av, body);
    if (m.userId) { // only sent to admins
      const tools = document.createElement('div');
      tools.className = 'chat-mod';
      tools.innerHTML = '<button data-a="del" title="Delete message">Delete</button><button data-a="mute" title="Mute for 1 hour">Mute 1h</button>';
      tools.addEventListener('click', guard(async (e) => {
        const a = e.target.dataset.a;
        if (a === 'del') await api(`/api/admin/chat/${m.id}/delete`, { method: 'POST' });
        if (a === 'mute') { await api('/api/admin/chat/mute', { method: 'POST', body: { userId: m.userId, minutes: 60, reason: 'chat' } }); toast(`${m.name} muted for 1 hour`); }
      }));
      el.appendChild(tools);
    }
    return el;
  }

  // Rain banner: the open rain with a Join button and countdown, otherwise when the next one comes.
  const rainEl = $('#chat-rain', panel), rainForm = $('#chat-rain-form', panel);
  let rain = null, rainSkew = 0;
  function drawRain() {
    if (!rain || (!rain.open && !rain.enabled && !rain.player?.enabled)) { rainEl.innerHTML = ''; return; }
    const o = rain.open;
    if (o) {
      const left = Math.max(0, Math.ceil((o.closesAt - (Date.now() + rainSkew)) / 1000));
      rainEl.innerHTML = `<div class="chat-rain"><span class="cr-ico" aria-hidden="true">🌧️</span><div class="cr-body"><b>◎ ${coins(o.pot)}</b><span>${o.entries} joined · ${left}s left</span></div>
        ${o.joined ? '<span class="rw-pill ok">Joined</span>' : `<button class="btn-green" data-rain="join">Join</button>`}
        ${rain.player?.enabled ? '<button class="btn-ghost" data-rain="add" title="Add Coins to this rain">+</button>' : ''}</div>`;
    } else {
      const mins = rain.nextAt ? Math.max(0, Math.round((rain.nextAt - Date.now()) / 60000)) : null;
      rainEl.innerHTML = `<div class="chat-rain idle"><span class="cr-ico" aria-hidden="true">☔</span><div class="cr-body"><span>${mins !== null ? `Next rain in about ${mins} min` : 'No rain scheduled'}</span></div>
        ${rain.player?.enabled ? '<button class="btn-ghost" data-rain="add">Make it rain</button>' : ''}</div>`;
    }
  }
  setInterval(() => { if (rain?.open) drawRain(); }, 1000);
  rainEl.addEventListener('click', guard(async (e) => {
    const a = e.target.closest('[data-rain]')?.dataset.rain;
    if (!a) return;
    if (!state.me) { location.hash = '#/login'; return; }
    if (a === 'join') {
      await api('/api/rain/join', { method: 'POST' });
      if (rain?.open) { rain.open.joined = true; rain.open.entries++; drawRain(); }
      toast('You joined the rain!');
    } else {
      rainForm.classList.remove('hidden');
      $('#chat-rain-amount', panel).focus();
    }
  }));
  $('.chat-tip-x', rainForm).addEventListener('click', () => rainForm.classList.add('hidden'));
  async function addRain(amount) {
    const r = await api('/api/rain', { method: 'POST', body: { amount } });
    setBalance(r.balance);
    toast(r.started ? `You made it rain ◎ ${coins(r.amount)}!` : `Added ◎ ${coins(r.amount)} to the rain`);
  }
  rainForm.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    await addRain(Number($('#chat-rain-amount', panel).value));
    rainForm.classList.add('hidden');
    $('#chat-rain-amount', panel).value = '';
  }));

  function render(st) {
    $('#chat-online', panel).textContent = st.online;
    if (st.rain) { rain = st.rain; rainSkew = rain.open ? rain.open.now - Date.now() : 0; drawRain(); }
    const stick = nearBottom() || local.version === null;
    const keep = new Set(st.messages.map((m) => m.id));
    // Deleted (or pruned) messages disappear.
    for (const el of [...list.children]) if (!keep.has(Number(el.dataset.id))) { local.ids.delete(Number(el.dataset.id)); el.remove(); }
    let added = false;
    for (const m of st.messages) {
      if (local.ids.has(m.id)) continue;
      local.ids.add(m.id);
      list.appendChild(row(m));
      added = true;
    }
    while (list.children.length > 150) { local.ids.delete(Number(list.firstElementChild.dataset.id)); list.firstElementChild.remove(); }
    if (stick) scrollDown(); else if (added) jump.classList.remove('hidden');
  }

  async function poll() {
    for (;;) {
      try {
        const st = await api(`/api/chat${local.version === null ? '' : `?v=${local.version}`}`);
        if (st.version !== local.version) render(st);
        local.version = st.version;
      } catch {
        await sleep(3000);
      }
    }
  }

  // Tipping: the Tip box (from a name click) and the /tip Name Amount command both end up here.
  const tipForm = $('#chat-tip', panel), tipAmount = $('#chat-tip-amount', panel);
  let tipTarget = null;
  function openTip(target) {
    if (!state.me) { location.hash = '#/login'; return; }
    tipTarget = target;
    $('#chat-tip-name', panel).textContent = target.name;
    tipForm.classList.remove('hidden');
    tipAmount.value = '';
    tipAmount.focus();
  }
  const closeTip = () => { tipTarget = null; tipForm.classList.add('hidden'); };
  $('.chat-tip-x', tipForm).addEventListener('click', closeTip);
  async function sendTip(target, amount) {
    const r = await api('/api/tips', { method: 'POST', body: { ...(target.messageId ? { messageId: target.messageId } : { name: target.name }), amount } });
    setBalance(r.balance);
    toast(`You tipped ${r.to} ${coins(r.amount)} Coins`);
  }
  tipForm.addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    if (!tipTarget) return;
    await sendTip(tipTarget, Number(tipAmount.value));
    closeTip();
  }));

  function composer() {
    const on = !!state.me;
    $('#chat-form', panel).classList.toggle('hidden', !on);
    $('#chat-login', panel).classList.toggle('hidden', on);
    if (!on) closeTip();
  }
  composer();
  addEventListener('hashchange', () => setTimeout(composer, 300));
  startChat.refresh = composer;

  $('#chat-form', panel).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    if (/^\/rain\b/i.test(text)) {
      const m = text.match(/^\/rain\s+(\d+(?:[.,]\d{1,2})?)$/i);
      if (!m) { toast('Use /rain Amount, e.g. /rain 100', true); return; }
      await addRain(Number(m[1].replace(',', '.')));
      input.value = '';
      return;
    }
    if (/^\/tip\b/i.test(text)) {
      // /tip Ann T. 25  (the name can have spaces, the amount is the last word)
      const m = text.match(/^\/tip\s+(.+?)\s+(\d+(?:[.,]\d{1,2})?)$/i);
      if (!m) { toast('Use /tip Name Amount, e.g. /tip Ann T. 10, or click a name in chat', true); return; }
      await sendTip({ name: m[1] }, Number(m[2].replace(',', '.')));
      input.value = '';
      return;
    }
    input.disabled = true;
    try {
      await api('/api/chat', { method: 'POST', body: { text } });
      input.value = '';
    } finally { input.disabled = false; input.focus(); }
  }));

  poll();
}
