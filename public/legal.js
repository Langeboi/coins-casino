// FeatureSpins: forgot / reset password, and the Terms and Privacy pages.
// The legal pages are built from the live config (bonus rules, fees, limits, operator details), so the numbers in
// them always match what the site actually does. They are a starting point: have your licence provider or a lawyer
// review them before you go live, and add anything your licence requires.

function viewForgot(v) {
  v.innerHTML = `<div class="card auth-box"><h1>Reset your password</h1>
    <p class="muted">Enter the email you signed up with. We'll send you a link to choose a new password.</p>
    <form id="f"><div style="display:grid;gap:12px">
      <label>Email<input name="email" type="email" required autocomplete="email"></label>
      <button class="btn-primary">Send reset link</button>
      <span class="muted"><a href="#/login" style="color:var(--accent)">Back to log in</a></span></div></form>
    <p id="sent" class="muted hidden"></p></div>`;
  $('#f').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const r = await api('/api/password/forgot', { method: 'POST', body: Object.fromEntries(new FormData(e.target)) });
    $('#f').classList.add('hidden');
    $('#sent').textContent = r.message;
    $('#sent').classList.remove('hidden');
  }));
}

function viewReset(v) {
  const token = new URLSearchParams(location.hash.split('?')[1] || '').get('token') || '';
  v.innerHTML = `<div class="card auth-box"><h1>Choose a new password</h1>
    ${token ? `<form id="f"><div style="display:grid;gap:12px">
      <label>New password (10+ characters)<input name="password" type="password" minlength="10" maxlength="128" required autocomplete="new-password"></label>
      <label>Repeat it<input name="again" type="password" minlength="10" maxlength="128" required autocomplete="new-password"></label>
      <button class="btn-primary">Save new password</button></div></form>
      <p class="muted small">Saving signs you out on every device. If you use 2FA, you'll still need your code to log in.</p>`
    : '<p>This link is missing its code. Open the link from the email again, or <a href="#/forgot" style="color:var(--accent)">ask for a new one</a>.</p>'}</div>`;
  if (!token) return;
  $('#f').addEventListener('submit', guard(async (e) => {
    e.preventDefault();
    const { password, again } = Object.fromEntries(new FormData(e.target));
    if (password !== again) throw new Error("The two passwords don't match");
    await api('/api/password/reset', { method: 'POST', body: { token, password } });
    state.me = null;
    renderAccount();
    toast('Password changed. Log in with your new password.');
    location.hash = '#/login';
  }));
}

// Operator line used on both pages and in the footer.
function operatorLine() {
  const o = state.cfg.operator || {};
  if (!o.name) return '';
  return `${esc(o.name)}${o.address ? `, ${esc(o.address)}` : ''}${o.licence ? `. Licensed${o.licensor ? ` by the ${esc(o.licensor)}` : ''} under licence ${esc(o.licence)}` : ''}.`;
}
function legalPage(v, title, sections) {
  const o = state.cfg.operator || {};
  v.innerHTML = `<div class="card legal"><h1>${title}</h1>
    ${o.name ? `<p class="muted">${operatorLine()}</p>` : '<p class="lose small">Operator details are not set yet (OPERATOR_NAME, OPERATOR_ADDRESS, LICENSE_NUMBER, LICENSOR, SUPPORT_EMAIL).</p>'}
    ${sections.map(([h, body]) => `<h2>${h}</h2>${body}`).join('')}
    <p class="muted small">Last updated: ${LEGAL_UPDATED}</p></div>`;
}
const LEGAL_UPDATED = '2026-12-19'; // change when you edit the wording below
const li = (items) => `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul>`;

function viewTerms(v) {
  const c = state.cfg, o = c.operator || {}, cpu = c.coinsPerUsd || 1;
  const wb = c.welcomeBonus || {}, dw = c.depositWagering || {};
  const usd = (cents) => `${coins(cents)} Coins (about $${(cents / 100 / cpu).toLocaleString(undefined, { maximumFractionDigits: 2 })})`;
  const contact = o.supportEmail ? `<a href="mailto:${esc(o.supportEmail)}" style="color:var(--accent)">${esc(o.supportEmail)}</a>` : 'a ticket on the <a href="#/help" style="color:var(--accent)">Help page</a>';
  const contrib = Object.entries(wb.wagerContribution || {}).filter(([, x]) => x < 1).map(([g, x]) => `${esc(g)} ${Math.round(x * 100)}%`).join(', ');
  legalPage(v, 'Terms and conditions', [
    ['1. Who we are', `<p>This website is operated by ${o.name ? operatorLine() : 'the operator named above'} By creating an account you agree to these terms, the <a href="#/privacy" style="color:var(--accent)">privacy policy</a> and the rules shown on each game.</p>`],
    ['2. Who can play', li([
      `You must be at least ${c.minAge || 18} years old, or the legal gambling age where you live if that is higher.`,
      `Players from these countries can't open an account or deposit: ${esc((c.blockedCountries || []).join(', ') || 'none listed')}. You may not use a VPN or false details to get around this.`,
      'You may only have one account. Accounts opened by the same person, household or device to claim bonuses more than once may be closed and their bonus winnings voided.',
      'You must play for yourself, with your own money, and not on behalf of anyone else.',
    ])],
    ['3. Your account and verification', li([
      'The details you give at signup must be true and kept up to date.',
      'We verify your identity, age and address (KYC) before your first withdrawal, and may ask for more documents at any time, including proof of where your funds come from.',
      'Keep your password and 2FA codes to yourself. You are responsible for everything done with your account.',
    ])],
    ['4. Coins, deposits and withdrawals', li([
      `Balances are shown in Coins. ${cpu} Coins are worth about 1 USD. Deposits are made in crypto and credited in Coins at the exchange rate when the payment is confirmed on the blockchain.`,
      `The minimum deposit is ${usd(c.deposits?.minCoins || 0)}. Payments below ${usd(c.deposits?.addressMinCoins || 0)}, payments made during a break or self-exclusion, and payments over your deposit limits are not credited automatically: our team credits them or sends them back.`,
      'Only send the coin shown, on the network shown, to the address shown. Crypto sent on the wrong network or to an old address may not be recoverable.',
      `Withdrawals need a verified account and no active bonus. The minimum withdrawal is ${usd(c.withdrawals?.minCoins || 0)}. Withdrawals are reviewed before they are sent.`,
      `Each deposit has to be wagered ${dw.multiplier || 3} times before it can be withdrawn for free. Withdrawing earlier is allowed, but ${dw.earlyWithdrawalFeePercent || 15}% of the part that hasn't been wagered is kept as a fee. The exact fee is shown before you confirm.`,
      'We may refuse or hold a withdrawal while we look into fraud, money laundering, bonus abuse or a breach of these terms, and may report it to the authorities where the law requires.',
    ])],
    ['5. Bonuses', li([
      `Deposit bonuses: ${(wb.depositMatches || [wb.matchPercent]).join('% / ')}% of your first ${(wb.depositMatches || [1]).length} deposits, up to ${usd(wb.maxBonus || 0)} each, minimum deposit ${usd(wb.minDeposit || 0)}. Bonuses are optional and can be turned off on the Bonuses page before you deposit.`,
      `Bonus money must be wagered ${wb.wagerMultiplier || 0} times before it can be withdrawn. While a bonus is active the maximum bet is ${usd(wb.maxBetWhileActive || 0)}, withdrawals are locked and player-versus-player games are closed.`,
      `Most games count 100% towards wagering.${contrib ? ` These count less: ${contrib}.` : ''}`,
      'You can forfeit a bonus at any time; the bonus money is then removed and withdrawals unlock.',
      'Rakeback, level rewards, reloads, races, rain, the daily case and promo codes are rewards we can change or end at any time. Rewards paid as a bonus carry wagering as shown when you claim them.',
      'Using several accounts, low-risk betting on opposite outcomes, or any other pattern meant to clear wagering without real risk voids the bonus and the winnings from it.',
    ])],
    ['6. Games and fairness', li([
      'Every game result is drawn on our server from a provably fair seed that you can verify on the Fairness page. Each game shows its payouts before you bet.',
      'If a game or our systems malfunction, the affected bets are void and stakes are returned. An obvious error in a payout or a balance may be corrected.',
      'Bets are final once the round has started. Disconnecting does not cancel a bet: open rounds are finished by the server.',
    ])],
    ['7. Responsible gambling', `<p>Gambling should be fun, not a way to make money. On your profile you can set daily, weekly and monthly deposit limits, take a break (24 hours to 30 days) or exclude yourself (6 months to 5 years). Breaks and exclusions can't be shortened. If gambling stops being fun, use them, and talk to an organisation such as <a href="https://www.begambleaware.org" target="_blank" rel="noopener" style="color:var(--accent)">BeGambleAware</a> or <a href="https://www.gamblingtherapy.org" target="_blank" rel="noopener" style="color:var(--accent)">Gambling Therapy</a>.</p>`],
    ['8. Things you must not do', li([
      'Use bots, scripts or anything that automates play, except the autobet tools on the site.',
      'Collude with other players, pass money between accounts to dodge wagering or fees, or use stolen funds or someone else\'s identity.',
      'Exploit a bug. Tell us about it instead: we reward good-faith reports.',
    ])],
    ['9. Closing accounts', `<p>You can ask us to close your account at any time; your withdrawable balance is paid out first. We may suspend or close an account that breaks these terms. We keep account and payment records for as long as anti-money-laundering law requires.</p>`],
    ['10. Complaints', `<p>Contact us through ${contact}. We answer within 14 days. If you aren't happy with our answer${o.licensor ? `, you can take the complaint to the ${esc(o.licensor)}` : ', you can take the complaint to our licensing authority'}.</p>`],
    ['11. Changes', '<p>We may update these terms. The date below shows the latest version; important changes are announced on the site before they apply.</p>'],
  ]);
}

function viewPrivacy(v) {
  const o = state.cfg.operator || {};
  const contact = o.supportEmail ? `<a href="mailto:${esc(o.supportEmail)}" style="color:var(--accent)">${esc(o.supportEmail)}</a>` : 'a ticket on the <a href="#/help" style="color:var(--accent)">Help page</a>';
  legalPage(v, 'Privacy policy', [
    ['What we collect', li([
      'Account details: name, email, password (stored only as a salted hash), date of birth, address, country and optional phone number.',
      'Verification documents (ID, proof of address, selfie). They are encrypted at rest and only our compliance staff can open them.',
      'Activity: bets, game results, deposits, withdrawals, bonuses, chat messages and support tickets.',
      'Technical data: IP address, browser and login times, used for security, fraud prevention and to enforce country restrictions.',
      'Crypto addresses and transaction hashes. Blockchains are public, so payments you make can be seen by anyone.',
    ])],
    ['Why we use it', li([
      'To run your account, pay out your winnings and give you support.',
      'Because the law requires it: age and identity checks, anti-money-laundering and counter-terrorist-financing rules, and responsible gambling.',
      'To keep the site safe: detecting fraud, multiple accounts and bonus abuse.',
    ])],
    ['Who we share it with', li([
      'Identity verification and payment providers we use to run the service, under contract and only for that purpose.',
      'Our licensing authority, law enforcement and financial intelligence units, when the law requires it.',
      'Nobody else. We don\'t sell your data or use it for third-party advertising.',
    ])],
    ['How long we keep it', '<p>For as long as your account is open, and afterwards for as long as anti-money-laundering and gambling law requires (usually at least 5 years after the account is closed).</p>'],
    ['Your rights', `<p>You can ask for a copy of your data, ask us to correct it, or ask us to delete it where the law allows us to. Contact us through ${contact}.</p>`],
    ['Cookies', '<p>We use one essential cookie to keep you logged in, and your browser\'s local storage for display settings. No tracking or advertising cookies.</p>'],
  ]);
}

// Operator line in the footer once the config has loaded.
(function footerOperator() {
  const tick = () => {
    if (!state.cfg) return setTimeout(tick, 200);
    const el = document.getElementById('footer-operator');
    if (el && state.cfg.operator?.name) el.textContent = ` · ${state.cfg.operator.name}${state.cfg.operator.licence ? `, licence ${state.cfg.operator.licence}` : ''}`;
  };
  tick();
})();
