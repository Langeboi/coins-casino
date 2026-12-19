const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
const build = require('./build');
const auth = require('./auth');
const audit = require('./audit');
const security = require('./security');
const ledger = require('./ledger');
const { reconcile } = require('./reconcile');
const { createPasswordReset } = require('./password-reset');
const mailer = require('./mailer');
const fair = require('./fair');
const bonus = require('./bonus');
const turnover = require('./turnover');
const profile = require('./profile');
const limits = require('./limits');
const vip = require('./vip');
const referrals = require('./referrals');
const { tx } = require('./db');
const { AppError } = require('./errors');
const multer = require('multer');
const { createWallet } = require('./wallet');
const { byCode } = require('./providers/payments');
const { SelfHostedProvider } = require('./providers/selfhosted');
const { createChainWatcher } = require('./chain/watcher');
const { createKyc } = require('./kyc');
const { createStats, toCsv } = require('./stats');
const { createChat } = require('./chat');
const { createTips } = require('./tips');
const { createSupport } = require('./support');
const history = require('./history');
const rewards = require('./rewards');
const { createRain } = require('./rain');
const { createRaces } = require('./races');
const { createPromos } = require('./promos');
const { createPerks } = require('./perks');
const { createCasino } = require('./casino');
const fxLib = require('./fx');
const roulette = require('./games/roulette');
const mega = require('./games/mega');
const crash = require('./games/crash');
const baccarat = require('./games/baccarat');
const blackjack = require('./games/blackjack');
const surge = require('./games/surge');
const dice = require('./games/dice');
const plinko = require('./games/plinko');
const mines = require('./games/mines');
const limbo = require('./games/limbo');
const towers = require('./games/towers');
const coinflip = require('./games/coinflip');
const jackpot = require('./games/jackpot');

// opts.engine (server.js): the shared-game loops only start on the engine leader (src/engine.js). Without one
// (tests, scripts) they start right away, as on a single server.
// On Postgres the set-up (tables, first rows) runs in one transaction, so servers starting at the same moment
// take turns instead of racing each other.
function createApp(args) {
  return args.db.dialect === 'pg' ? tx(args.db, () => buildApp(args)) : buildApp(args);
}

function buildApp({ db, payments, fx = fxLib.createFx(), ...opts }) {
  const app = express();
  const engine = opts.engine || null;
  const loops = [];
  const loop = (table) => { loops.push(table); return table; };
  // Request handlers that nudge a round forward (crash, jackpot) only do so on the leader; elsewhere the
  // leader's loop moves it within a few hundred ms.
  const nudge = (table) => { if (!engine || engine.isLeader()) table.tick(); };
  const wallet = createWallet(db, payments);
  app.locals.wallet = wallet;
  // Self-hosted deposits: the blockchain watcher (started by server.js, or by tests with runOnce()).
  if (payments instanceof SelfHostedProvider) app.locals.chainWatcher = createChainWatcher({ db, wallet, provider: payments });
  const kyc = createKyc(db);
  const rouletteTable = roulette.createRoulette(db);
  loop(rouletteTable);
  app.locals.roulette = rouletteTable;
  const megaTable = mega.createMega(db);
  loop(megaTable);
  app.locals.mega = megaTable;
  const crashTable = crash.createCrash(db);
  loop(crashTable);
  app.locals.crash = crashTable;
  // Live chat. Bots and announcements hook in through app.locals.chat.postAs() / onMessage() (README: Adding bots).
  const chat = createChat(db);
  app.locals.chat = chat;
  const tips = createTips(db, chat);
  // PvP: coinflip lobbies and the shared jackpot pot.
  const coinflipTable = coinflip.createCoinflip(db);
  app.locals.coinflip = coinflipTable;
  const jackpotTable = jackpot.createJackpot(db, { chat });
  loop(jackpotTable);
  app.locals.jackpot = jackpotTable;
  const support = createSupport(db);
  // Promotions: chat rain, wager races, promo codes, reloads, the daily case and achievements (all pay through rewards.js).
  rewards.init(db);
  const rain = createRain(db, chat);
  loop(rain);
  app.locals.rain = rain;
  const races = createRaces(db, chat);
  loop(races);
  app.locals.races = races;
  const promos = createPromos(db);
  const perks = createPerks(db);
  // Slots and live games from a licensed game aggregator (src/casino.js).
  const casino = createCasino(db, opts.casinoFetch ? { fetchImpl: opts.casinoFetch } : {});
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.kyc.maxFileBytes, files: 1, fields: 5, fieldSize: 1024, parts: 8 } });
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(security.headers);
  const { limit } = security;
  const MIN = 60_000, HOUR = 3_600_000;
  const byUser = (req) => req.user.id;
  const ipOf = (req) => req.ip;
  const logAudit = (req, action, target = null, details = null) => audit.log(db, { actorId: req.user?.id ?? null, action, target, ip: ipOf(req), details });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((out) => res.json(out ?? { ok: true })).catch(next);
  // Blocked countries (config.blockedCountries), by the visitor's IP country when the proxy / CDN sends it
  // (GEO_COUNTRY_HEADER). Signing up, logging in and depositing are refused; withdrawing never is, so a player
  // who travels can always take their money out.
  const geoBlock = (req, res, next) => {
    const h = config.geoCountryHeader && String(req.headers[config.geoCountryHeader] || '').toUpperCase();
    if (h && config.blockedCountries.includes(h)) return next(new AppError("Sorry, we can't accept players from your country.", 451));
    next();
  };
  const passwordReset = createPasswordReset(db, { auth, mailer: opts.mailer || mailer });

  // Payment webhooks: signature checked by the provider adapter. Errors return 4xx so the provider retries.
  const rawJson = express.raw({ type: '*/*', limit: '100kb' });
  const hook = (fn) => (req, res) => {
    Promise.resolve().then(() => fn(req.body.toString('utf8'), req.headers))
      .then((out) => res.json(out || { ok: true }))
      .catch((e) => { console.warn('webhook rejected:', e.message); res.status(e.status && e.status < 500 ? e.status : 400).json({ error: 'rejected' }); });
  };
  const hookLimit = limit('webhook', 120, MIN);
  app.post('/api/webhooks/payments/deposit', hookLimit, rawJson, hook(wallet.handleDepositWebhook));
  app.post('/api/webhooks/payments/payout', hookLimit, rawJson, hook(wallet.handlePayoutWebhook));
  // Casino game aggregator: seamless-wallet calls (bet / win / rollback / balance). Signed with CASINO_API_SECRET.
  app.post('/api/webhooks/casino', limit('casino-wallet', 6000, MIN), rawJson, (req, res, next) => {
    try { const out = casino.wallet(req.body.toString('utf8'), req.headers); res.status(out.status).json(out.body); } catch (e) { next(e); }
  });

  // Play mode: the betting bots (src/bots.js) all come from one IP, so they skip the per-IP limit. Per-user limits still apply.
  const ipLimit = limit('api-ip', 600, MIN);
  const isBot = (req) => {
    const m = /(?:^|;\s*)sid=([0-9a-f]{64})/.exec(req.headers.cookie || '');
    return !!(m && auth.userFromToken(db, m[1])?.is_bot);
  };
  app.use('/api', security.sameOrigin, config.MODE === 'play' ? (req, res, next) => (isBot(req) ? next() : ipLimit(req, res, next)) : ipLimit);
  app.use(express.json({ limit: '20kb', strict: true }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '..', 'public'), { dotfiles: 'deny', index: 'index.html' }));

  const secureCookie = process.env.NODE_ENV === 'production' || config.PUBLIC_URL.startsWith('https://');
  const cookieOpts = { httpOnly: true, sameSite: 'strict', secure: secureCookie, path: '/', maxAge: auth.SESSION_MS };
  const meta = (req) => ({ ip: ipOf(req), userAgent: req.get('user-agent') });
  const requireUser = (req, res, next) => {
    const s = auth.fromToken(db, req.cookies.sid);
    if (!s) return next(new AppError('Please log in', 401));
    req.user = s.user;
    req.session = s.session;
    next();
  };

  // For load balancers and the multi-server test: is this server up, and does it run the shared rounds?
  app.get('/api/health', (req, res) => res.json({ ok: true, engine: engine ? engine.role() : 'leader', db: db.dialect || 'sqlite', pid: process.pid }));
  app.get('/api/config', (req, res) => res.json({
    ...build.status(),
    mode: config.MODE, kycRequired: config.kyc.required, deposits: config.deposits, withdrawals: { minCoins: config.withdrawals.minCoins, maxCoins: config.withdrawals.maxCoins, payouts: config.withdrawals.payouts }, roulette: config.roulette, baccarat: config.baccarat, surge: surge.rules(), crash: config.crash, dice: config.dice, plinko: plinko.boards(), mines: config.mines, limbo: config.limbo, towers: config.towers, pvp: config.pvp, coinflip: config.coinflip, jackpot: config.jackpot,
    operator: config.operator, minAge: config.MIN_AGE, blockedCountries: config.blockedCountries,
    coinsPerUsd: config.COINS_PER_USD, minBet: config.MIN_BET, welcomeBonus: config.welcomeBonus, depositWagering: config.depositWagering, currencies: payments.currencies(),
    avatars: profile.AVATAR_PRESETS, responsibleGambling: config.responsibleGambling,
    chat: { enabled: config.chat.enabled, maxLength: config.chat.maxLength }, referrals: { commission: config.referrals.commission, lateLinkDays: config.referrals.lateLinkDays }, tips: { enabled: config.tips.enabled, minCoins: config.tips.minCoins, minLevel: config.tips.minLevel }, vip: vip.publicConfig(), megaWheel: mega.WHEEL, casinoConnected: casino.status().connected,
  }));

  app.get('/api/games/blackjack/rules', (req, res) => res.json(blackjack.rules()));
  app.get('/api/games/surge/rules', (req, res) => res.json(surge.rules()));

  app.post('/api/signup', geoBlock, limit('signup', 10, HOUR), wrap((req, res) => {
    const id = auth.signup(db, req.body || {});
    res.cookie('sid', auth.createSession(db, id, meta(req)), cookieOpts);
    audit.log(db, { actorId: id, action: 'signup', ip: ipOf(req) });
    // A referral code that can't be used never blocks the signup: the account is made and the reason is returned.
    let referral = null;
    if (req.body?.referralCode) {
      try { referral = { linked: true, ...referrals.link(db, id, req.body.referralCode, { ip: ipOf(req) }) }; } catch (e) { referral = { linked: false, error: e.message }; }
    }
    return { ...auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)), referral };
  }));
  app.post('/api/login', geoBlock, limit('login-ip', 30, 15 * MIN),
    limit('login-email', 10, 15 * MIN, (req) => String(req.body?.email || '').toLowerCase().slice(0, 200)),
    wrap((req, res) => {
      const { userId, token } = auth.login(db, req.body?.email, req.body?.password, req.body?.code, meta(req));
      res.cookie('sid', token, cookieOpts);
      audit.log(db, { actorId: userId, action: 'login', ip: ipOf(req) });
      return auth.publicUser(auth.userFromToken(db, token));
    }));
  app.post('/api/logout', wrap((req, res) => {
    auth.destroySession(db, req.cookies.sid);
    res.clearCookie('sid', { path: '/' });
  }));
  // Forgot password. Always the same answer, sent before the email goes out, so it can't tell whether an account exists.
  app.post('/api/password/forgot', limit('pw-forgot', 10, HOUR), wrap((req) => {
    passwordReset.request(req.body?.email, ipOf(req)).catch((e) => console.error('password reset', e.message));
    return { ok: true, message: 'If that email has an account, a reset link is on its way. It works for 30 minutes.' };
  }));
  app.post('/api/password/reset', limit('pw-reset', 20, HOUR), wrap((req) => {
    const userId = passwordReset.reset(req.body?.token, req.body?.password);
    audit.log(db, { actorId: userId, action: 'password_reset', ip: ipOf(req) });
    return { ok: true };
  }));

  // Public: the shared roulette table (names shown as "Ann T."). Marks your own bets when logged in.
  app.get('/api/games/roulette/state', wrap((req) => rouletteTable.state(auth.userFromToken(db, req.cookies.sid)?.id ?? null)));
  app.get('/api/games/mega/state', wrap((req) => megaTable.state(auth.userFromToken(db, req.cookies.sid)?.id ?? null)));
  // Public: the shared crash round. Long-poll: pass ?v=<version> from the last answer and it replies the
  // moment anything changes (a bet, a cash-out, launch, crash, new round), or after 15 s.
  app.get('/api/games/crash/state', (req, res, next) => {
    const userId = auth.userFromToken(db, req.cookies.sid)?.id ?? null;
    let open = true;
    res.on('close', () => { open = false; });
    const heldFrom = Date.now();
    crashTable.waitForChange(req.query.v, 15_000).then(() => {
      if (!open) return;
      nudge(crashTable);
      // How long the request waited here for a change, so the browser can tell it from network time (public/clock.js).
      res.json({ ...crashTable.state(userId), heldMs: Date.now() - heldFrom });
    }).catch(next);
  });
  // Public: PvP coinflip lobbies and the jackpot pot. Long-poll like crash (?v=<version>).
  const longPoll = (table, before) => (req, res, next) => {
    const userId = auth.userFromToken(db, req.cookies.sid)?.id ?? null;
    let open = true;
    res.on('close', () => { open = false; });
    table.waitForChange(req.query.v, 15_000).then(() => {
      if (!open) return;
      before?.();
      res.json(table.state(userId));
    }).catch(next);
  };
  app.get('/api/games/coinflip/state', longPoll(coinflipTable));
  app.get('/api/games/jackpot/state', longPoll(jackpotTable, () => nudge(jackpotTable)));
  // Public: chat. Long-poll like crash: pass ?v=<version> and it answers on the next message or after 25 s.
  app.get('/api/chat', (req, res, next) => {
    const s = auth.fromToken(db, req.cookies.sid), viewer = s?.user;
    const isStaff = !!(viewer?.is_admin && viewer.totp_enabled && s.session.mfa_at); // same bar as /api/admin
    chat.seen(viewer ? `u${viewer.id}` : `ip${ipOf(req)}`);
    let open = true;
    res.on('close', () => { open = false; });
    chat.waitForChange(req.query.v, 25_000).then(() => {
      if (!open) return;
      res.json({ ...chat.state({ admin: isStaff }), rain: rain.state(viewer?.id ?? null) });
    }).catch(next);
  });
  // Public: latest settled bets for the lobby feed. Names are shown as "First L." like the roulette table.
  const liveBetsSql = (where) => db.prepare(`SELECT b.id, b.game, b.amount, b.payout, b.created_at, u.first_name, u.last_name
    FROM bets b JOIN users u ON u.id = b.user_id WHERE b.status = 'settled' ${where} ORDER BY b.id DESC LIMIT 15`);
  const liveAll = liveBetsSql(''), liveBig = liveBetsSql('AND b.payout >= 10 * b.amount AND b.payout > 0');
  const liveRow = (r) => ({ id: r.id, game: r.game, amount: r.amount, payout: r.payout, at: r.created_at,
    name: `${r.first_name}${r.last_name ? ` ${r.last_name[0].toUpperCase()}.` : ''}` });
  app.get('/api/casino/games', (req, res) => res.json(casino.catalog()));
  app.get('/api/bets/live', (req, res) => res.json({ all: liveAll.all().map(liveRow), big: liveBig.all().map(liveRow) }));
  // Public: both wager races with their leaderboards (your own place too when logged in).
  app.get('/api/races', wrap((req) => races.state(auth.userFromToken(db, req.cookies.sid)?.id ?? null)));
  app.get('/api/rain', wrap((req) => rain.state(auth.userFromToken(db, req.cookies.sid)?.id ?? null)));
  app.use('/api', requireUser, limit('api-user', 300, MIN, byUser));
  app.post('/api/chat', limit('chat-ip', 30, MIN), wrap((req) => chat.post(req.user, req.body?.text)));
  // Gift Coins to another player: { messageId } from the Tip button or { name } from /tip, plus { amount } in Coins.
  app.post('/api/tips', limit('tip', 30, MIN, byUser), wrap((req) => {
    const r = tips.send(req.user, req.body || {});
    logAudit(req, 'tip_sent', `tip:${r.id}`, { amount: r.amount });
    return r;
  }));
  // Chat rain: join the open one, or start / add to one from your own balance.
  app.post('/api/rain/join', limit('rain-join', 20, MIN, byUser), wrap((req) => rain.join(req.user, ipOf(req))));
  app.post('/api/rain', limit('rain-add', 10, MIN, byUser), wrap((req) => {
    const r = rain.contribute(req.user, req.body || {});
    logAudit(req, 'rain_contributed', `rain:${r.rainId}`, { amount: r.amount });
    return r;
  }));
  // Rewards page: reloads, the daily case, achievements and promo codes.
  app.get('/api/rewards', wrap((req) => perks.status(req.user.id)));
  app.post('/api/rewards/reload/:period', limit('reward-claim', 20, MIN, byUser), wrap((req) => perks.claimReload(req.user.id, req.params.period, ipOf(req))));
  app.post('/api/rewards/case', limit('reward-claim', 20, MIN, byUser), wrap((req) => perks.openCase(req.user.id, ipOf(req))));
  app.post('/api/rewards/achievements/:id/claim', limit('reward-claim', 20, MIN, byUser), wrap((req) => perks.claimAchievement(req.user.id, String(req.params.id))));
  // Promo codes: few tries, so codes can't be guessed.
  app.post('/api/promo/redeem', limit('promo-user', 10, 15 * MIN, byUser), limit('promo-ip', 20, 15 * MIN), wrap((req) => {
    const r = promos.redeem(req.user, req.body?.code, ipOf(req));
    logAudit(req, 'promo_redeemed', `promo:${r.code}`, { amount: r.amount, mode: r.mode });
    return r;
  }));
  app.get('/api/me', wrap((req) => ({
    ...auth.publicUser(req.user), bonus: bonus.activeSummary(db, req.user.id), wagering: turnover.status(db, req.user.id),
    avatar: profile.avatarInfo(db, req.user.id), exclusion: limits.activeExclusion(db, req.user.id),
    level: vip.level(db, req.user.id), supportUnread: support.unreadCount(req.user.id),
    ...(req.user.is_admin ? { adminQueue: { ...wallet.queueCounts(), support: support.waitingCount() } } : {}),
  })));

  // Profile: avatar, stats, account settings
  const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.avatar.maxBytes, files: 1 } });
  // Fiat currencies for the deposit page (display only: balances stay in Coins).
  app.get('/api/fx', wrap(() => fx.table()));
  app.post('/api/profile/currency', wrap((req) => {
    const code = String(req.body?.currency || '').toUpperCase();
    if (!fxLib.isSupported(code)) throw new AppError('Unsupported currency', 400);
    db.prepare('UPDATE users SET display_currency = ? WHERE id = ?').run(code, req.user.id);
    return { displayCurrency: code };
  }));
  app.get('/api/profile/stats', wrap((req) => profile.stats(db, req.user.id)));
  app.post('/api/profile/avatar/preset', wrap((req) => profile.setAvatarPreset(db, req.user.id, req.body?.preset)));
  app.post('/api/profile/avatar', avatarUpload.single('file'), wrap((req) => profile.uploadAvatar(db, req.user.id, req.file)));
  app.get('/api/profile/avatar', (req, res, next) => {
    try {
      const a = profile.readAvatar(db, req.user.id);
      res.set({ 'Content-Type': a.mime, 'Cache-Control': 'private, max-age=86400', 'Content-Security-Policy': "default-src 'none'" });
      res.send(a.data);
    } catch (e) { next(e); }
  });
  app.get('/api/profile/security', wrap((req) => ({ activeSessions: profile.sessionCount(db, req.user.id) })));
  app.post('/api/profile/password', limit('password', 10, 15 * MIN, byUser), wrap((req) => {
    profile.changePassword(db, auth, req.user.id, req.cookies.sid, req.body || {});
    logAudit(req, 'password_changed');
  }));
  app.post('/api/profile/logout-others', wrap((req) => profile.logoutOthers(db, auth, req.user.id, req.cookies.sid)));
  app.post('/api/profile/details', wrap((req) => profile.updateDetails(db, req.user.id, req.body || {})));

  // Responsible gambling
  app.get('/api/limits', wrap((req) => limits.status(db, req.user.id)));
  app.post('/api/limits/deposit', wrap((req) => tx(db, () => limits.setDepositLimit(db, req.user.id, req.body?.period, req.body?.limit))));
  app.post('/api/limits/deposit/cancel', wrap((req) => limits.cancelPending(db, req.user.id, req.body?.period)));
  app.post('/api/limits/exclusion', wrap((req) => {
    if (req.body?.confirm !== true) throw new AppError('Please confirm');
    return tx(db, () => limits.startExclusion(db, req.user.id, req.body?.kind, req.body?.length));
  }));

  // Two-factor authentication (required for admins, optional for players)
  const mfaLimit = limit('2fa', 10, 15 * MIN, byUser);
  app.post('/api/account/2fa/setup', mfaLimit, wrap((req) => auth.startTotp(db, req.user)));
  app.post('/api/account/2fa/enable', mfaLimit, wrap((req, res) => {
    auth.enableTotp(db, req.user, req.session.token_hash, req.body?.code);
    auth.destroyOtherSessions(db, req.user.id, req.cookies.sid);
    logAudit(req, '2fa_enabled');
  }));
  app.post('/api/account/2fa/disable', mfaLimit, wrap((req) => {
    auth.disableTotp(db, req.user, req.body?.password, req.body?.code);
    logAudit(req, '2fa_disabled');
  }));
  // Log out everywhere else (lost phone, shared computer...).
  app.post('/api/account/sessions/revoke-others', wrap((req) => {
    auth.destroyOtherSessions(db, req.user.id, req.cookies.sid);
    logAudit(req, 'sessions_revoked');
  }));

  // Provably fair
  app.get('/api/fair', wrap((req) => fair.publicSeed(db, req.user.id)));
  app.post('/api/fair/rotate', wrap((req) => {
    const cs = req.body?.clientSeed;
    if (cs !== undefined && (typeof cs !== 'string' || !/^[\w-]{1,64}$/.test(cs))) throw new AppError('Client seed: 1-64 letters, digits, - or _');
    return tx(db, () => fair.rotate(db, req.user.id, cs));
  }));
  // Active seed pair plus the last 20 revealed ones (for the verifier page).
  app.get('/api/fair/seeds', wrap((req) => history.seeds(db, req.user.id, fair)));

  // Personal bet history and stats. Filters: ?game=&from=YYYY-MM-DD&to=YYYY-MM-DD&outcome=win|loss|push&page=&pageSize=
  app.get('/api/bets/history', wrap((req) => history.list(db, req.user.id, req.query)));
  app.get('/api/bets/stats', wrap((req) => history.stats(db, req.user.id, req.query)));
  app.get('/api/bets/:id(\\d+)', wrap((req) => history.one(db, req.user.id, req.params.id)));

  // Support tickets (Help page). Staff answer them under /api/admin/support.
  const ticketLimit = limit('support', 30, HOUR, byUser);
  app.get('/api/support/tickets', wrap((req) => support.list(req.user.id)));
  app.post('/api/support/tickets', ticketLimit, wrap((req) => support.create(req.user, req.body || {})));
  app.get('/api/support/tickets/:id', wrap((req) => support.get(req.user.id, req.params.id)));
  app.post('/api/support/tickets/:id/reply', ticketLimit, wrap((req) => support.reply(req.user, req.params.id, req.body || {})));
  app.post('/api/support/tickets/:id/close', wrap((req) => support.close(req.user.id, req.params.id)));

  // Games
  app.use('/api/games', limit('games', 600, MIN, byUser)); // ~10 bets a second
  app.post('/api/games/roulette/bet', wrap((req) => rouletteTable.placeBet(req.user.id, req.body || {})));
  app.post('/api/games/mega/bet', wrap((req) => megaTable.placeBet(req.user.id, req.body || {})));
  app.post('/api/games/crash/bet', wrap((req) => { nudge(crashTable); return crashTable.placeBet(req.user.id, req.body || {}); }));
  app.post('/api/games/crash/cashout', wrap((req) => { nudge(crashTable); return crashTable.cashout(req.user.id); }));
  app.post('/api/games/coinflip', wrap((req) => coinflipTable.create(req.user.id, req.body || {})));
  app.post('/api/games/coinflip/:id/join', wrap((req) => coinflipTable.join(req.user.id, req.params.id)));
  app.post('/api/games/coinflip/:id/bot', wrap((req) => coinflipTable.callBot(req.user.id, req.params.id)));
  app.post('/api/games/coinflip/:id/cancel', wrap((req) => coinflipTable.cancel(req.user.id, req.params.id)));
  app.post('/api/games/jackpot/enter', wrap((req) => { nudge(jackpotTable); return jackpotTable.enter(req.user.id, req.body || {}); }));
  app.post('/api/games/jackpot/leave', wrap((req) => jackpotTable.leave(req.user.id)));
  app.post('/api/games/dice', wrap((req) => dice.play(db, req.user.id, req.body || {})));
  app.post('/api/games/plinko', wrap((req) => plinko.play(db, req.user.id, req.body || {})));
  // Mines and Towers: one open round per game. GET returns it (or null) so a reload can pick it back up.
  for (const [name, g] of [['mines', mines], ['towers', towers]]) {
    app.get(`/api/games/${name}`, wrap((req) => ({ round: g.active(db, req.user.id) })));
    app.post(`/api/games/${name}/start`, wrap((req) => g.start(db, req.user.id, req.body || {})));
    app.post(`/api/games/${name}/pick`, wrap((req) => g.pick(db, req.user.id, req.body || {})));
    app.post(`/api/games/${name}/cashout`, wrap((req) => g.cashout(db, req.user.id)));
    app.post(`/api/games/${name}/auto`, wrap((req) => g.auto(db, req.user.id, req.body || {})));
  }
  app.post('/api/casino/launch', limit('casino-launch', 30, MIN, byUser), wrap((req) => casino.launch(req.user, req.body?.gameId, `${config.PUBLIC_URL}/#/${req.body?.kind === 'live' ? 'live' : 'slots'}`)));
  app.post('/api/games/limbo', wrap((req) => limbo.play(db, req.user.id, req.body || {})));
  app.post('/api/games/baccarat', wrap((req) => baccarat.play(db, req.user.id, req.body || {})));
  app.get('/api/games/blackjack', wrap((req) => ({ hand: blackjack.active(db, req.user.id) })));
  app.post('/api/games/blackjack/start', wrap((req) => blackjack.start(db, req.user.id, req.body || {})));
  app.post('/api/games/blackjack/action', wrap((req) => blackjack.action(db, req.user.id, req.body || {})));
  app.get('/api/games/surge', wrap((req) => surge.active(db, req.user.id)));
  app.post('/api/games/surge/start', wrap((req) => surge.start(db, req.user.id, req.body || {})));
  app.post('/api/games/surge/action', wrap((req) => surge.action(db, req.user.id, req.body || {})));
  // Settled bets only: an active blackjack hand's result holds the dealer's hidden card.
  app.get('/api/bets', wrap((req) => db.prepare("SELECT id, game, amount, payout, nonce, result, created_at FROM bets WHERE user_id = ? AND status = 'settled' ORDER BY id DESC LIMIT 30").all(req.user.id)
    .map((b) => ({ ...b, result: JSON.parse(b.result) }))));

  // Wallet
  app.get('/api/wallet/updates', wrap((req) => wallet.depositUpdates(req.user.id, req.query.since)));
  app.get('/api/wallet', wrap((req) => ({ transactions: tips.describe(wallet.transactions(req.user.id)), deposits: wallet.listDeposits(req.user.id), withdrawals: wallet.listWithdrawals(req.user.id) })));
  app.get('/api/wallet/rates', wrap(() => wallet.rates()));
  // Live wagering: active bonus progress and deposit wagering, polled by the top bar after bets.
  app.get('/api/wagering', wrap((req) => ({ balance: ledger.balance(db, req.user.id), bonus: bonus.activeSummary(db, req.user.id), deposit: turnover.status(db, req.user.id) })));
  // What a withdrawal of N Coins would cost right now (early-withdrawal fee on deposits not wagered 3x).
  app.get('/api/wallet/withdraw-quote', wrap((req) => {
    const n = Math.round(Number(req.query.coins) * 100);
    if (!Number.isSafeInteger(n) || n <= 0) throw new AppError('Enter an amount');
    return { ...turnover.quote(db, req.user.id, n), bonusActive: !!bonus.active(db, req.user.id) };
  }));
  app.get('/api/wallet/address/:currency', geoBlock, limit('deposit-address', 60, HOUR, byUser), wrap((req) => wallet.depositAddress(req.user.id, req.params.currency)));
  app.post('/api/wallet/withdrawals/:id/cancel', wrap((req) => {
    const id = Number(req.params.id);
    wallet.cancelWithdrawal(req.user.id, id);
    logAudit(req, 'withdrawal_cancelled', `withdrawal:${id}`);
  }));
  app.post('/api/wallet/deposit', geoBlock, limit('deposit', 20, HOUR, byUser), wrap((req) => wallet.requestDeposit(req.user.id, req.body || {})));
  app.post('/api/wallet/withdraw', limit('withdraw', 10, HOUR, byUser), wrap(async (req) => {
    const w = await wallet.withdraw(req.user.id, req.body || {});
    logAudit(req, 'withdrawal_requested', `withdrawal:${w.id}`, { coins: w.coins, currency: w.currency, status: w.status });
    return w;
  }));
  if (config.MODE === 'play') {
    // Play mode only: pretend the chain confirmed one of your pending deposits, through the real webhook code path.
    app.post('/api/dev/confirm-deposit', wrap((req) => {
      const d = db.prepare("SELECT * FROM deposits WHERE id = ? AND user_id = ? AND status = 'waiting'").get(Number(req.body?.id), req.user.id);
      if (!d) throw new AppError('No waiting deposit with that id', 404);
      const { body, headers } = payments.fakeDepositIpn(d.provider_id, d.id, d.coins_requested);
      return wallet.handleDepositWebhook(body, headers);
    }));
    // Play mode only: pretend someone sent `coins` worth of crypto to your permanent address. It shows up as
    // confirming straight away and is credited a few seconds later, both through the real webhook code path.
    app.post('/api/dev/simulate-address-deposit', wrap(async (req) => {
      const a = db.prepare('SELECT * FROM deposit_addresses WHERE user_id = ? AND currency = ?').get(req.user.id, String(req.body?.currency));
      if (!a) throw new AppError('Open the deposit address for that coin first', 404);
      const coins = Number(req.body?.coins);
      if (!(coins > 0 && coins <= 100_000 * config.COINS_PER_USD)) throw new AppError('Enter an amount');
      const usd = coins / config.COINS_PER_USD;
      const cryptoPaid = await payments.estimateCrypto(a.currency, usd);
      const need = byCode(a.currency).confirmations;
      const paymentId = `mock-pay-${crypto.randomBytes(6).toString('hex')}`;
      const txHash = crypto.randomBytes(32).toString('hex');
      const send = (status, confirmations) => {
        const { body, headers } = payments.fakeAddressIpn({ parentId: a.provider_ref, paymentId, code: a.currency, cryptoPaid, status, confirmations, txHash });
        return wallet.handleDepositWebhook(body, headers);
      };
      await send('confirming', 0);
      const delay = Math.min(Math.max(Number(req.body?.delayMs ?? 6000), 0), 30_000);
      setTimeout(() => {
        send('confirming', Math.max(1, Math.floor(need / 2))).then(() => new Promise((r) => setTimeout(r, delay / 2)))
          .then(() => send('finished', need)).catch((e) => console.warn('simulated deposit failed', e.message));
      }, delay / 2);
      return { ok: true, cryptoPaid };
    }));
  }

  // Levels and rakeback (the balance menu in the top bar)
  app.get('/api/vip', wrap((req) => vip.status(db, req.user.id)));
  app.post('/api/vip/rakeback/claim', limit('rakeback', 30, MIN, byUser), wrap((req) => tx(db, () => vip.claim(db, req.user.id))));
  app.post('/api/vip/rewards/claim', limit('vip-rewards', 30, MIN, byUser), wrap((req) => tx(db, () => vip.claimRewards(db, req.user.id))));

  // Referrals / affiliates
  app.get('/api/affiliate', wrap((req) => referrals.status(db, req.user.id)));
  app.post('/api/affiliate/claim', limit('affiliate-claim', 30, MIN, byUser), wrap((req) => tx(db, () => referrals.claim(db, req.user.id))));
  app.post('/api/affiliate/code', limit('affiliate-code', 10, HOUR, byUser), wrap((req) => {
    const r = referrals.setCode(db, req.user.id, req.body?.code);
    logAudit(req, 'referral_code_changed', null, r);
    return r;
  }));
  app.post('/api/affiliate/referrer', limit('affiliate-link', 10, HOUR, byUser), wrap((req) => referrals.link(db, req.user.id, req.body?.code, { ip: ipOf(req), late: true })));

  // Bonus
  app.get('/api/bonus', wrap((req) => bonus.status(db, req.user.id)));
  app.post('/api/bonus/forfeit', wrap((req) => tx(db, () => bonus.forfeit(db, req.user.id))));
  app.post('/api/bonus/welcome', wrap((req) => bonus.setWelcomeOptIn(db, req.user.id, !!req.body?.optIn)));

  // KYC (manual document review)
  app.get('/api/kyc', wrap((req) => kyc.status(req.user)));
  app.post('/api/kyc/documents', limit('kyc-upload', 30, HOUR, byUser), upload.single('file'), wrap((req) => kyc.upload(req.user, req.body?.docType, req.file)));
  app.delete('/api/kyc/documents/:id', wrap((req) => kyc.removeDocument(req.user, Number(req.params.id))));
  app.post('/api/kyc/submit', wrap((req) => kyc.submit(req.user)));

  // Admin. Every admin request needs: is_admin, 2FA turned on, and this session verified with a 2FA code.
  // Every admin action is written to the audit log.
  const requireAdmin = (req, res, next) => {
    if (!req.user.is_admin) return next(new AppError('Admins only', 403));
    if (!req.user.totp_enabled) return next(Object.assign(new AppError('Turn on two-factor authentication on your profile page to use the admin area', 403), { extra: { mfaSetupRequired: true } }));
    if (!req.session.mfa_at) return next(Object.assign(new AppError('Log in again with your 2FA code to use the admin area', 403), { extra: { mfaRequired: true } }));
    next();
  };
  app.use('/api/admin', requireAdmin, limit('admin', 120, MIN, byUser));
  app.get('/api/admin/kyc', wrap(() => kyc.queue()));
  app.get('/api/admin/casino', wrap(() => casino.status()));
  app.post('/api/admin/casino/sync', wrap(async (req) => { const r = await casino.sync(); logAudit(req, 'casino_catalog_synced', null, r); return r; }));
  app.get('/api/admin/kyc/documents/:id', (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const d = kyc.readDocument(id);
      logAudit(req, 'kyc_document_viewed', `kyc_document:${id}`);
      res.set({
        'Content-Type': d.mime, 'Content-Disposition': `inline; filename="${d.name}"`, 'Cache-Control': 'no-store',
        'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
      });
      res.send(d.data);
    } catch (e) { next(e); }
  });
  app.post('/api/admin/kyc/:userId', wrap((req) => {
    const userId = Number(req.params.userId);
    const out = kyc.review(req.user.id, userId, req.body?.decision, req.body?.note);
    logAudit(req, 'kyc_review', `user:${userId}`, { decision: req.body?.decision, note: req.body?.note ?? null });
    return out;
  }));
  app.get('/api/admin/users', wrap((req) => {
    const q = `%${String(req.query.q || '').trim()}%`;
    return db.prepare(`SELECT id, email, first_name, last_name, balance, kyc_status, created_at FROM users
      WHERE email LIKE ? OR first_name LIKE ? OR last_name LIKE ? ORDER BY id DESC LIMIT 50`).all(q, q, q);
  }));
  // Give or take Coins. Positive adds, negative removes. Logged in the ledger with the admin and reason.
  app.post('/api/admin/users/:id/adjust', wrap((req) => {
    const cents = Math.round(Number(req.body?.coins) * 100);
    const reason = String(req.body?.reason || '').trim().slice(0, 200);
    if (!Number.isInteger(cents) || cents === 0) throw new AppError('Enter a non-zero amount of Coins');
    if (Math.abs(cents) > 12_000_000_00) throw new AppError('Amount is too large');
    if (!reason) throw new AppError('Add a reason');
    const userId = Number(req.params.id);
    const out = tx(db, () => ({ balance: ledger.post(db, userId, 'admin_adjustment', cents, `admin:${req.user.id}: ${reason}`) }));
    logAudit(req, 'balance_adjusted', `user:${userId}`, { cents, reason });
    return out;
  }));
  // Stats. Every endpoint takes ?from=YYYY-MM-DD&to=YYYY-MM-DD&bucket=hour|day|week|month (UTC). Add format=csv to users for a download.
  const stats = createStats(db);
  app.get('/api/admin/stats/overview', wrap((req) => stats.overview(req.query)));
  app.get('/api/admin/stats/games', wrap((req) => stats.games(req.query)));
  app.get('/api/admin/stats/games/:game', wrap((req) => stats.game(req.params.game, req.query)));
  app.get('/api/admin/stats/users', (req, res, next) => {
    try {
      const out = stats.users(req.query);
      if (req.query.format !== 'csv') return res.json(out);
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="players.csv"', 'Cache-Control': 'no-store' });
      res.send(toCsv(out.users));
    } catch (e) { next(e); }
  });
  app.get('/api/admin/stats/users/:id', wrap((req) => stats.user(req.params.id, req.query)));
  app.get('/api/admin/stats/payments', wrap((req) => stats.payments(req.query)));
  app.get('/api/admin/stats/bonuses', wrap((req) => stats.bonuses(req.query)));
  app.get('/api/admin/withdrawals', wrap(async (req) => ({
    payouts: config.withdrawals.payouts, rates: await wallet.rates().catch(() => ({})), withdrawals: wallet.adminWithdrawals(req.query.view === 'history' ? 'history' : 'pending'),
  })));
  // Self-hosted: each chain's data source, last scan and first address (check it matches your own wallet).
  app.get('/api/admin/chains', wrap(() => ({ provider: app.locals.chainWatcher ? 'selfhosted' : config.MODE === 'play' ? 'mock' : 'nowpayments', chains: app.locals.chainWatcher ? app.locals.chainWatcher.status() : [] })));
  app.get('/api/admin/deposits', wrap((req) => wallet.adminDeposits(req.query.view === 'recent' ? 'recent' : 'held')));
  // One deposit / withdrawal with its whole timeline and ledger rows.
  app.get('/api/admin/payments/:kind/:id', wrap((req) => wallet.adminPayment(req.params.kind === 'withdrawal' ? 'withdrawal' : 'deposit', req.params.id)));
  app.post('/api/admin/deposits/:id/resolve', wrap((req) => {
    const id = Number(req.params.id);
    const out = wallet.resolveHeldDeposit(id, req.body?.decision, req.user.id, req.body?.note);
    logAudit(req, 'held_deposit_resolved', `deposit:${id}`, { decision: req.body?.decision, note: req.body?.note ?? null });
    return out;
  }));
  app.post('/api/admin/withdrawals/:id/approve', wrap(async (req) => {
    const id = Number(req.params.id);
    const w = db.prepare('SELECT user_id FROM withdrawals WHERE id = ?').get(id);
    if (w && w.user_id === req.user.id) throw new AppError('Another admin must approve your own withdrawal', 403);
    logAudit(req, 'withdrawal_approved', `withdrawal:${id}`);
    return wallet.processWithdrawal(id, req.user.id);
  }));
  app.post('/api/admin/withdrawals/:id/reject', wrap((req) => {
    const id = Number(req.params.id);
    if (!String(req.body?.note || '').trim()) throw new AppError('Add a reason: the player sees it');
    wallet.reject(id, req.body?.note, req.user.id);
    logAudit(req, 'withdrawal_rejected', `withdrawal:${id}`, { note: req.body?.note ?? null });
  }));
  app.post('/api/admin/withdrawals/:id/mark-sent', wrap((req) => {
    const id = Number(req.params.id);
    const w = db.prepare('SELECT user_id FROM withdrawals WHERE id = ?').get(id);
    if (w && w.user_id === req.user.id) throw new AppError('Another admin must approve your own withdrawal', 403);
    wallet.markSent(id, req.user.id, req.body?.txHash);
    logAudit(req, 'withdrawal_marked_sent', `withdrawal:${id}`, { txHash: req.body?.txHash || null });
  }));
  // Roulette bonus round: the next round is a bonus round (shown to players once its betting closes, marked admin-triggered).
  app.get('/api/admin/roulette/bonus', wrap(() => rouletteTable.adminState()));
  app.post('/api/admin/roulette/bonus', wrap((req) => {
    const cancel = req.body?.cancel === true;
    const out = cancel ? rouletteTable.cancelBonus() : rouletteTable.triggerBonus();
    logAudit(req, cancel ? 'roulette_bonus_cancelled' : 'roulette_bonus_triggered', 'roulette:next');
    return out;
  }));
  app.post('/api/admin/chat/:id/delete', wrap((req) => {
    chat.remove(req.params.id, req.user.id);
    logAudit(req, 'chat_message_deleted', `chat:${Number(req.params.id)}`);
  }));
  app.post('/api/admin/chat/mute', wrap((req) => {
    const out = chat.mute(req.body?.userId, req.body?.minutes, req.body?.reason, req.user.id);
    logAudit(req, 'chat_mute', `user:${Number(req.body?.userId)}`, { minutes: Number(req.body?.minutes), reason: req.body?.reason ?? null });
    return out;
  }));
  app.get('/api/admin/support', wrap((req) => ({ waiting: support.waitingCount(), tickets: support.queue(String(req.query.view || 'open')) })));
  app.get('/api/admin/support/:id', wrap((req) => support.adminGet(req.params.id)));
  app.post('/api/admin/support/:id/reply', wrap((req) => {
    const out = support.adminReply(req.user, req.params.id, req.body || {});
    logAudit(req, 'support_reply', `ticket:${out.id}`, { close: !!req.body?.close });
    return out;
  }));
  app.post('/api/admin/support/:id/status', wrap((req) => {
    const out = support.adminSetStatus(req.params.id, req.body?.status);
    logAudit(req, 'support_status', `ticket:${out.id}`, { status: out.status });
    return out;
  }));
  // Promotions admin: settings for rain / races / reloads / daily case / achievements, promo codes, rain history.
  app.get('/api/admin/rewards', wrap(() => ({
    settings: rewards.settingsView(), promos: promos.list(), rains: rain.recent(20), ipGuard: config.rewards.ipGuard,
    races: db.prepare('SELECT race, settled_at, winners FROM race_results ORDER BY settled_at DESC LIMIT 10').all().map((r) => ({ ...r, winners: JSON.parse(r.winners) })),
  })));
  app.post('/api/admin/rewards/settings/:section', wrap((req) => {
    const out = rewards.saveSettings(db, String(req.params.section), req.body?.values, req.user.id);
    logAudit(req, 'reward_settings_changed', `settings:${out.section}`, out.changed);
    return out;
  }));
  app.post('/api/admin/promos', wrap((req) => {
    const p = promos.create(req.user.id, req.body || {});
    logAudit(req, 'promo_created', `promo:${p.code}`, { amount: p.amount, mode: p.mode, maxUses: p.max_uses });
    return p;
  }));
  app.post('/api/admin/promos/:id/active', wrap((req) => {
    const p = promos.setActive(req.params.id, !!req.body?.active);
    logAudit(req, p.active ? 'promo_enabled' : 'promo_disabled', `promo:${p.code}`);
    return p;
  }));
  app.post('/api/admin/rain/start', wrap((req) => {
    const r = rain.adminStart(req.user.id, req.body?.coins);
    logAudit(req, 'rain_started', `rain:${r.id}`, { pot: r.pot });
    return r;
  }));
  app.get('/api/admin/audit', wrap(() => audit.recent(db, 200)));
  // Tamper check: every balance equals its ledger, and the audit chain is unbroken.
  app.get('/api/admin/integrity', wrap(() => ({ ledger: ledger.audit(db), auditLog: audit.verify(db), payments: reconcile(db) })));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const max = req.path === '/api/profile/avatar' ? `${config.avatar.maxBytes / 1024} KB` : '10 MB';
      err = new AppError(err.code === 'LIMIT_FILE_SIZE' ? `File is too large (max ${max})` : 'Upload failed');
    }
    if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') err = new AppError('Bad request body');
    if (err.audit) {
      try { audit.log(db, { ...err.audit, ip: ipOf(req) }); } catch (e) { console.error('audit failed', e); }
    }
    if (!(err instanceof AppError)) console.error(err);
    const status = err instanceof AppError ? err.status : 500;
    res.status(status).json({ error: err instanceof AppError ? err.message : 'Something went wrong', ...(err instanceof AppError ? err.extra : null) });
  });
  // Shared-game loops: now, or once this server becomes the engine leader.
  const startLoops = () => { for (const t of loops) t.start(); };
  if (engine) {
    engine.onLeader(startLoops);
    engine.onStop(() => { for (const t of loops) t.stop(); });
  } else startLoops();
  return app;
}

module.exports = { createApp };
