// Lobby: welcome offer, roulette jackpot, the Originals grid and a live feed of everyone's bets.
const LOBBY_GAMES = [
  { id: 'roulette', name: 'Roulette', tag: 'Red, black or 14x green', tone: 'red',
    art: '<circle cx="48" cy="48" r="38" fill="#ef4b5a"/><circle cx="48" cy="48" r="26" fill="#1b222e"/><circle cx="48" cy="48" r="10" fill="#35c27d"/>' },
  { id: 'mega', name: 'Mega Roulette', tag: '1x, 2x, 5x or a rare 50x', tone: 'amber',
    art: '<circle cx="48" cy="52" r="36" fill="#3d8bfd"/><path d="M48 52L48 16A36 36 0 0 1 81 38Z" fill="#9b6bff"/><path d="M48 52L81 38A36 36 0 0 1 74 77Z" fill="#ff5d8f"/><path d="M48 52L48 16A36 36 0 0 0 44 16.2Z" fill="#f2b632"/><circle cx="48" cy="52" r="17" fill="#1b222e"/><path d="M40 4h16l-8 13z" fill="#fff"/>' },
  { id: 'crash', name: 'Crash', tag: 'Cash out before it pops', tone: 'blue',
    art: '<path d="M10 84C42 82 66 58 84 14" fill="none" stroke="#6aa8ff" stroke-width="7" stroke-linecap="round"/><circle cx="84" cy="14" r="7" fill="#f2b632"/>' },
  { id: 'blackjack', name: 'Blackjack', tag: 'Beat the dealer to 21', tone: 'green',
    art: '<rect x="16" y="16" width="42" height="60" rx="6" fill="#e6ebf2" transform="rotate(-10 37 46)"/><rect x="40" y="18" width="42" height="60" rx="6" fill="#fff" transform="rotate(8 61 48)"/><text x="52" y="58" font-family="Space Grotesk, sans-serif" font-weight="700" font-size="22" fill="#c8303e">21</text>' },
  { id: 'baccarat', name: 'Baccarat', tag: 'Player, banker or tie', tone: 'purple',
    art: '<rect x="10" y="22" width="34" height="52" rx="6" fill="#6aa8ff"/><rect x="52" y="22" width="34" height="52" rx="6" fill="#ef4b5a"/><text x="20" y="54" font-family="Space Grotesk, sans-serif" font-weight="700" font-size="18" fill="#10161f">P</text><text x="62" y="54" font-family="Space Grotesk, sans-serif" font-weight="700" font-size="18" fill="#10161f">B</text>' },
  { id: 'dice', name: 'Dice', tag: 'Pick your own odds', tone: 'amber',
    art: '<rect x="22" y="22" width="52" height="52" rx="10" fill="#f2b632"/><g fill="#2f2814"><circle cx="36" cy="36" r="5"/><circle cx="48" cy="48" r="5"/><circle cx="60" cy="60" r="5"/></g>' },
  { id: 'plinko', name: 'Plinko', tag: 'Up to 10,000x', tone: 'orange',
    art: '<g fill="#e6ebf2" opacity=".55"><circle cx="48" cy="18" r="4"/><circle cx="36" cy="34" r="4"/><circle cx="60" cy="34" r="4"/><circle cx="24" cy="50" r="4"/><circle cx="48" cy="50" r="4"/><circle cx="72" cy="50" r="4"/></g><circle cx="54" cy="42" r="7" fill="#ff8a3d"/><rect x="14" y="70" width="14" height="12" rx="3" fill="#ef4b5a"/><rect x="32" y="70" width="14" height="12" rx="3" fill="#ff8a3d"/><rect x="50" y="70" width="14" height="12" rx="3" fill="#f2b632"/><rect x="68" y="70" width="14" height="12" rx="3" fill="#35c27d"/>' },
  { id: 'mines', name: 'Mines', tag: 'Find gems, dodge mines', tone: 'green',
    art: '<g fill="#2a3647"><rect x="14" y="14" width="20" height="20" rx="4"/><rect x="62" y="14" width="20" height="20" rx="4"/><rect x="14" y="62" width="20" height="20" rx="4"/><rect x="38" y="62" width="20" height="20" rx="4"/><rect x="14" y="38" width="20" height="20" rx="4"/><rect x="62" y="38" width="20" height="20" rx="4"/></g><path d="M40 16h16l6 8-14 16-14-16z" fill="#35c27d"/><circle cx="72" cy="72" r="10" fill="#ef4b5a"/>' },
  { id: 'limbo', name: 'Limbo', tag: 'Set a target, up to 1,000,000x', tone: 'purple',
    art: '<path d="M12 80h72" stroke="#3a4a62" stroke-width="5" stroke-linecap="round"/><text x="48" y="60" text-anchor="middle" font-family="Space Grotesk, sans-serif" font-weight="700" font-size="30" fill="#a77bff">2.00x</text>' },
  { id: 'towers', name: 'Towers', tag: 'Climb nine rows', tone: 'amber',
    art: '<g fill="#2a3647"><rect x="16" y="66" width="18" height="12" rx="3"/><rect x="62" y="66" width="18" height="12" rx="3"/><rect x="16" y="48" width="18" height="12" rx="3"/><rect x="39" y="48" width="18" height="12" rx="3"/><rect x="39" y="30" width="18" height="12" rx="3"/><rect x="62" y="30" width="18" height="12" rx="3"/><rect x="16" y="12" width="18" height="12" rx="3"/><rect x="39" y="12" width="18" height="12" rx="3"/><rect x="62" y="12" width="18" height="12" rx="3"/></g><circle cx="48" cy="72" r="6" fill="#f2b632"/><circle cx="71" cy="54" r="6" fill="#f2b632"/><circle cx="25" cy="36" r="6" fill="#f2b632"/>' },
  { id: 'coinflip', name: 'Coinflip', tag: 'PvP · heads or tails', tone: 'amber',
    art: '<circle cx="40" cy="50" r="28" fill="#aab6c8"/><circle cx="40" cy="50" r="20" fill="none" stroke="#6b778a" stroke-width="3"/><circle cx="58" cy="42" r="28" fill="#f2b632"/><circle cx="58" cy="42" r="20" fill="none" stroke="#b9831a" stroke-width="3"/><text x="58" y="50" text-anchor="middle" font-family="Space Grotesk, sans-serif" font-weight="700" font-size="22" fill="#6b4800">H</text>' },
  { id: 'jackpot', name: 'Jackpot', tag: 'PvP · winner takes the pot', tone: 'purple',
    art: '<circle cx="48" cy="50" r="30" fill="none" stroke="#3d8bfd" stroke-width="14" stroke-dasharray="80 200"/><circle cx="48" cy="50" r="30" fill="none" stroke="#f2b632" stroke-width="14" stroke-dasharray="60 200" stroke-dashoffset="-80"/><circle cx="48" cy="50" r="30" fill="none" stroke="#35c27d" stroke-width="14" stroke-dasharray="49 200" stroke-dashoffset="-140"/><path d="M40 8h16l-8 12z" fill="#e6ebf2"/>' },
];
const LOBBY_NAMES = Object.fromEntries(LOBBY_GAMES.map((g) => [g.id, g.name]));

function viewLobby(v) {
  const wb = state.cfg.welcomeBonus;
  const signedIn = !!state.me;
  v.innerHTML = `
    <div class="lobby">
      <div class="promo-row">
        <section class="promo promo-blue">
          <span class="promo-kicker">WELCOME OFFER</span>
          <h1>Double your first deposit</h1>
          <p>${(wb.depositMatches || [wb.matchPercent]).map((m) => `${m}%`).join(' · ')} on your first ${(wb.depositMatches || [1]).length} deposits, up to ${coins(wb.maxBonus)} Coins each. Wager the bonus ${wb.wagerMultiplier}x to unlock it.</p>
          <a class="promo-btn" href="${signedIn ? '#/wallet' : '#/signup'}">${signedIn ? 'Deposit now' : 'Sign up'}</a>
        </section>
        <section class="promo promo-green">
          <span class="promo-kicker">ROULETTE JACKPOT</span>
          <h2 class="num"><span class="coin-dot"></span> <span id="lobby-jp">–</span></h2>
          <p>Green three rounds in a row pays the whole pot to everyone on green.</p>
          <a class="promo-btn promo-btn-green" href="#/roulette">Play roulette</a>
        </section>
      </div>
      <section>
        <h2 class="lobby-h">FeatureSpins Originals <span>provably fair</span></h2>
        <div class="game-grid">
          ${LOBBY_GAMES.map((g) => `<a class="game-card tone-${g.tone}" href="#/${g.id}">
            <div class="game-art"><svg viewBox="0 0 96 96" aria-hidden="true">${g.art}</svg></div>
            <div class="game-meta"><b>${g.name}</b><span>${g.tag}</span></div>
          </a>`).join('')}
        </div>
      </section>
      <section>
        <div class="pill-tabs" id="feed-tabs"><button class="on" data-feed="all">All bets</button><button data-feed="big">Big wins</button></div>
        <div class="feed-wrap"><table class="feed">
          <thead><tr><th>Game</th><th>Player</th><th>Time</th><th class="r">Bet</th><th class="r">Multiplier</th><th class="r">Payout</th></tr></thead>
          <tbody id="feed-body"><tr><td colspan="6" class="muted">Loading…</td></tr></tbody>
        </table></div>
      </section>
    </div>`;

  const local = { feed: 'all', data: null, timer: null };
  const alive = () => document.body.contains(v) && v.querySelector('.lobby');
  const time = (at) => new Date(at.replace(' ', 'T') + 'Z').toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const render = () => {
    const rows = local.data?.[local.feed] || [];
    $('#feed-body').innerHTML = rows.length ? rows.map((r) => {
      const mult = r.amount ? r.payout / r.amount : 0;
      const net = r.payout - r.amount, won = net > 0;
      return `<tr><td class="feed-game">${esc(LOBBY_NAMES[r.game] || r.game)}</td><td>${esc(r.name)}</td><td class="muted">${time(r.at)}</td>
        <td class="r num">${coins(r.amount)}</td><td class="r num muted">${mult.toFixed(2)}x</td>
        <td class="r num ${won ? 'win' : 'muted'}">${won ? '+' : ''}${coins(net)}</td></tr>`;
    }).join('') : `<tr><td colspan="6" class="muted">${local.feed === 'big' ? 'No 10x+ wins yet.' : 'No bets yet. Be the first.'}</td></tr>`;
  };
  const load = async () => {
    if (!alive()) return clearInterval(local.timer);
    try { local.data = await api('/api/bets/live'); render(); } catch { /* keep the last feed */ }
  };
  v.querySelectorAll('[data-feed]').forEach((b) => b.addEventListener('click', () => {
    local.feed = b.dataset.feed;
    v.querySelectorAll('[data-feed]').forEach((x) => x.classList.toggle('on', x === b));
    render();
  }));
  api('/api/games/roulette/state').then((s) => { if (alive() && s.jackpot) $('#lobby-jp').textContent = coins(s.jackpot.amount); }).catch(() => {});
  load();
  local.timer = setInterval(load, 5000);
}
