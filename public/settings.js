// FeatureSpins: player preferences (sound, volume, motion), the sound effects engine and the Settings page.
// Loaded first so games can call sfx.play('win') and prefs.reducedMotion() at any time.
// Preferences live in localStorage, so they stick on this device without an account.

const PREFS_KEY = 'fs-prefs';
const PREF_DEFAULTS = { sound: true, volume: 0.6, motion: 'system', bigWins: true };

const prefs = {
  ...PREF_DEFAULTS,
  load() {
    try { Object.assign(this, PREF_DEFAULTS, JSON.parse(localStorage.getItem(PREFS_KEY) || '{}')); } catch { /* keep defaults */ }
    this.apply();
  },
  set(patch) {
    Object.assign(this, patch);
    const { sound, volume, motion, bigWins } = this;
    localStorage.setItem(PREFS_KEY, JSON.stringify({ sound, volume, motion, bigWins }));
    this.apply();
  },
  // 'system' follows the OS setting (prefers-reduced-motion), 'reduce' always cuts animations, 'full' never does.
  reducedMotion() {
    if (this.motion === 'reduce') return true;
    if (this.motion === 'full') return false;
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  },
  apply() {
    document.documentElement.classList.toggle('reduce-motion', this.reducedMotion());
    document.documentElement.classList.toggle('force-motion', this.motion === 'full');
    paintSoundButton();
  },
};

// ------------------------------------------------------------------ Sound effects
// Small synthesized sounds (Web Audio), so there are no audio files to download. Games call sfx.play(name).
const SOUNDS = {
  // [frequency Hz, start s, length s, wave, gain]
  click: [[880, 0, 0.04, 'square', 0.12]],
  bet: [[520, 0, 0.06, 'triangle', 0.35], [780, 0.05, 0.07, 'triangle', 0.25]],
  tick: [[1400, 0, 0.025, 'square', 0.08]],
  win: [[660, 0, 0.1, 'triangle', 0.35], [880, 0.09, 0.1, 'triangle', 0.35], [1320, 0.18, 0.22, 'triangle', 0.3]],
  bigwin: [[523, 0, 0.12, 'triangle', 0.35], [659, 0.1, 0.12, 'triangle', 0.35], [784, 0.2, 0.12, 'triangle', 0.35], [1047, 0.3, 0.4, 'triangle', 0.35], [1568, 0.42, 0.35, 'sine', 0.2]],
  lose: [[300, 0, 0.12, 'sawtooth', 0.12], [220, 0.1, 0.18, 'sawtooth', 0.1]],
  cashout: [[990, 0, 0.07, 'square', 0.15], [1480, 0.06, 0.16, 'triangle', 0.3]],
  card: [[2400, 0, 0.03, 'triangle', 0.12]],
  notify: [[740, 0, 0.09, 'sine', 0.3], [988, 0.1, 0.16, 'sine', 0.3]],
};

const sfx = {
  ctx: null,
  last: {},
  play(name) {
    if (!prefs.sound || !prefs.volume || !SOUNDS[name]) return;
    // The same sound at most every 70 ms (100 plinko balls landing shouldn't be a wall of noise).
    const now = performance.now();
    if (now - (this.last[name] || 0) < 70) return;
    this.last[name] = now;
    try {
      this.ctx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === 'suspended') this.ctx.resume();
      const t0 = this.ctx.currentTime;
      for (const [freq, start, len, type, gain] of SOUNDS[name]) {
        const osc = this.ctx.createOscillator(), g = this.ctx.createGain();
        osc.type = type; osc.frequency.value = freq;
        const peak = gain * prefs.volume;
        g.gain.setValueAtTime(0.0001, t0 + start);
        g.gain.exponentialRampToValueAtTime(peak, t0 + start + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + start + len);
        osc.connect(g).connect(this.ctx.destination);
        osc.start(t0 + start); osc.stop(t0 + start + len + 0.02);
      }
    } catch { /* no audio available */ }
  },
};

// Quick mute button in the top bar.
function paintSoundButton() {
  const b = document.getElementById('sound-toggle');
  if (!b) return;
  const on = prefs.sound && prefs.volume > 0;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = on ? 'Mute sounds' : 'Turn sounds on';
  b.setAttribute('aria-label', b.title);
  b.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/>${on ? '<path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>' : '<path d="M17 9l5 6M22 9l-5 6"/>'}</svg>`;
}
function wireSoundButton() {
  const b = document.getElementById('sound-toggle');
  if (!b) return;
  b.addEventListener('click', () => {
    const on = !(prefs.sound && prefs.volume > 0);
    prefs.set({ sound: on, volume: on && !prefs.volume ? 0.6 : prefs.volume });
    if (on) sfx.play('notify');
  });
  paintSoundButton();
}

prefs.load();
matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => prefs.apply());
document.addEventListener('DOMContentLoaded', wireSoundButton);

// ------------------------------------------------------------------ Settings page
function viewSettings(v) {
  const seg = (name, value, options) => `<div class="dseg set-seg" data-pref="${name}">${options.map(([val, label]) => `<button type="button" data-val="${val}" class="${String(value) === String(val) ? 'on' : ''}">${label}</button>`).join('')}</div>`;
  const os = matchMedia('(prefers-reduced-motion: reduce)').matches;
  v.innerHTML = `
    <div class="page-head"><h1>Settings</h1><p class="muted">Saved on this device.</p></div>
    <div class="settings-grid">
      <div class="card set-card"><h2>Sound</h2>
        <div class="set-row"><div><b>Sound effects</b><div class="muted small">Bets, wins, cash-outs and cards.</div></div>${seg('sound', prefs.sound, [[true, 'On'], [false, 'Off']])}</div>
        <div class="set-row"><div><b>Volume</b><div class="muted small" id="volv">${Math.round(prefs.volume * 100)}%</div></div>
          <input type="range" id="vol" min="0" max="100" step="5" value="${Math.round(prefs.volume * 100)}" aria-label="Volume"></div>
        <div class="set-row"><div><b>Test</b><div class="muted small">Play a few of the sounds.</div></div>
          <div class="row">${['bet', 'win', 'bigwin', 'cashout', 'lose'].map((s) => `<button type="button" class="chip" data-try="${s}">${s === 'bigwin' ? 'Big win' : s[0].toUpperCase() + s.slice(1)}</button>`).join('')}</div></div>
      </div>
      <div class="card set-card"><h2>Animations</h2>
        <div class="set-row"><div><b>Reduce motion</b><div class="muted small">Cuts spins, slides and flashes down to instant changes. Your device is set to ${os ? '<b>reduce</b>' : '<b>full</b>'} motion.</div></div>
          ${seg('motion', prefs.motion, [['system', 'Follow device'], ['reduce', 'Reduce'], ['full', 'Full']])}</div>
        <div class="set-row"><div><b>Big win celebration</b><div class="muted small">A special sound when a bet pays 10x or more.</div></div>${seg('bigWins', prefs.bigWins, [[true, 'On'], [false, 'Off']])}</div>
        <div class="motion-demo" aria-hidden="true"><span></span></div>
      </div>
      <div class="card set-card"><h2>More</h2>
        <p class="muted">Deposit limits, breaks and self-exclusion are under <a class="link" href="#/profile/limits">Responsible gambling</a>. Seeds and result checks are on the <a class="link" href="#/fairness">Fairness</a> page.</p>
        <button type="button" class="btn-ghost" id="setreset">Reset to defaults</button>
      </div>
    </div>`;
  const parse = (x) => (x === 'true' ? true : x === 'false' ? false : x);
  v.querySelectorAll('[data-pref]').forEach((g) => g.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
    prefs.set({ [g.dataset.pref]: parse(b.dataset.val) });
    g.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    if (g.dataset.pref === 'sound' && prefs.sound) sfx.play('notify');
  })));
  const vol = $('#vol');
  vol.addEventListener('input', () => { prefs.set({ volume: Number(vol.value) / 100 }); $('#volv').textContent = `${vol.value}%`; });
  vol.addEventListener('change', () => sfx.play('bet'));
  v.querySelectorAll('[data-try]').forEach((b) => b.addEventListener('click', () => sfx.play(b.dataset.try)));
  $('#setreset').addEventListener('click', () => { prefs.set({ ...PREF_DEFAULTS }); viewSettings(v); toast('Settings reset'); });
}
