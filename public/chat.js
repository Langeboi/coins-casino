// Live chat panel. Everything a player typed is inserted with textContent, never innerHTML.
// v2 key: the chat now starts hidden for everyone until they open it.
const CHAT_KEY = 'chat-open-v2';

function startChat() {
  const panel = document.createElement('aside');
  panel.className = 'chat';
  panel.innerHTML = `
    <div class="chat-head"><b>Chat</b><span class="chat-online"><i></i><span id="chat-online">0</span> online</span><button class="chat-close" title="Hide chat" aria-label="Hide chat">×</button></div>
    <div class="chat-list" id="chat-list" aria-live="polite"></div>
    <button class="chat-jump hidden" id="chat-jump">New messages ↓</button>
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
  // On phones the panel covers the page, so it always starts closed there.
  if (innerWidth < 900) document.body.classList.remove('chat-open');
  else setOpen(saved === '1');
  toggle.addEventListener('click', () => setOpen(!document.body.classList.contains('chat-open')));
  $('.chat-close', panel).addEventListener('click', () => setOpen(false));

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
    name.textContent = m.name;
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

  function render(st) {
    $('#chat-online', panel).textContent = st.online;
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

  function composer() {
    const on = !!state.me;
    $('#chat-form', panel).classList.toggle('hidden', !on);
    $('#chat-login', panel).classList.toggle('hidden', on);
  }
  composer();
  addEventListener('hashchange', () => setTimeout(composer, 300));
  startChat.refresh = composer;

  $('#chat-form', panel).addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.disabled = true;
    try {
      await api('/api/chat', { method: 'POST', body: { text } });
      input.value = '';
    } finally { input.disabled = false; input.focus(); }
  }));

  poll();
}
