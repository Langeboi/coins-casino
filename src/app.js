const path = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
const auth = require('./auth');
const ledger = require('./ledger');
const fair = require('./fair');
const bonus = require('./bonus');
const profile = require('./profile');
const limits = require('./limits');
const { tx } = require('./db');
const { AppError } = require('./errors');
const multer = require('multer');
const { createWallet } = require('./wallet');
const { createKyc } = require('./kyc');
const { createStats, toCsv } = require('./stats');
const roulette = require('./games/roulette');
const crash = require('./games/crash');
const baccarat = require('./games/baccarat');
const blackjack = require('./games/blackjack');
const dice = require('./games/dice');
const plinko = require('./games/plinko');

function createApp({ db, payments }) {
  const app = express();
  const wallet = createWallet(db, payments);
  const kyc = createKyc(db);
  const rouletteTable = roulette.createRoulette(db);
  rouletteTable.start();
  app.locals.roulette = rouletteTable;
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.kyc.maxFileBytes, files: 1 } });
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' });
    next();
  });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).then((out) => res.json(out ?? { ok: true })).catch(next);

  // Payment webhooks: signature checked by the provider adapter. Errors return 4xx so the provider retries.
  const rawJson = express.raw({ type: '*/*', limit: '100kb' });
  const hook = (fn) => (req, res) => {
    Promise.resolve().then(() => fn(req.body.toString('utf8'), req.headers))
      .then((out) => res.json(out || { ok: true }))
      .catch((e) => { console.warn('webhook rejected:', e.message); res.status(e.status && e.status < 500 ? e.status : 400).json({ error: 'rejected' }); });
  };
  app.post('/api/webhooks/payments/deposit', rawJson, hook(wallet.handleDepositWebhook));
  app.post('/api/webhooks/payments/payout', rawJson, hook(wallet.handlePayoutWebhook));

  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '..', 'public')));

  const cookieOpts = { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: auth.SESSION_MS };
  const requireUser = (req, res, next) => {
    const u = auth.userFromToken(db, req.cookies.sid);
    if (!u) return next(new AppError('Please log in', 401));
    req.user = u;
    next();
  };

  app.get('/api/config', (req, res) => res.json({
    mode: config.MODE, kycRequired: config.kyc.required, deposits: config.deposits, withdrawals: { minCoins: config.withdrawals.minCoins }, roulette: config.roulette, baccarat: config.baccarat, crash: config.crash, dice: config.dice, plinko: plinko.boards(),
    minBet: config.MIN_BET, maxBet: config.MAX_BET, welcomeBonus: config.welcomeBonus, currencies: payments.currencies(),
    avatars: profile.AVATAR_PRESETS, responsibleGambling: config.responsibleGambling,
  }));

  app.get('/api/games/blackjack/rules', (req, res) => res.json(blackjack.rules()));

  app.post('/api/signup', wrap((req, res) => {
    const id = auth.signup(db, req.body || {});
    res.cookie('sid', auth.createSession(db, id), cookieOpts);
    return auth.publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  }));
  app.post('/api/login', wrap((req, res) => {
    const token = auth.login(db, req.body?.email, req.body?.password);
    res.cookie('sid', token, cookieOpts);
    return auth.publicUser(auth.userFromToken(db, token));
  }));
  app.post('/api/logout', wrap((req, res) => {
    if (req.cookies.sid) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies.sid);
    res.clearCookie('sid');
  }));

  // Public: the shared roulette table (names shown as "Ann T."). Marks your own bets when logged in.
  app.get('/api/games/roulette/state', wrap((req) => rouletteTable.state(auth.userFromToken(db, req.cookies.sid)?.id ?? null)));
  app.use('/api', requireUser);
  app.get('/api/me', wrap((req) => ({
    ...auth.publicUser(req.user), bonus: bonus.status(db, req.user.id).active,
    avatar: profile.avatarInfo(db, req.user.id), exclusion: limits.activeExclusion(db, req.user.id),
  })));

  // Profile: avatar, stats, account settings
  const avatarUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.avatar.maxBytes, files: 1 } });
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
  app.post('/api/profile/password', wrap((req) => profile.changePassword(db, auth, req.user.id, req.cookies.sid, req.body || {})));
  app.post('/api/profile/logout-others', wrap((req) => profile.logoutOthers(db, req.user.id, req.cookies.sid)));
  app.post('/api/profile/details', wrap((req) => profile.updateDetails(db, req.user.id, req.body || {})));

  // Responsible gambling
  app.get('/api/limits', wrap((req) => limits.status(db, req.user.id)));
  app.post('/api/limits/deposit', wrap((req) => tx(db, () => limits.setDepositLimit(db, req.user.id, req.body?.period, req.body?.limit))));
  app.post('/api/limits/deposit/cancel', wrap((req) => limits.cancelPending(db, req.user.id, req.body?.period)));
  app.post('/api/limits/exclusion', wrap((req) => {
    if (req.body?.confirm !== true) throw new AppError('Please confirm');
    return tx(db, () => limits.startExclusion(db, req.user.id, req.body?.kind, req.body?.length));
  }));

  // Provably fair
  app.get('/api/fair', wrap((req) => fair.publicSeed(db, req.user.id)));
  app.post('/api/fair/rotate', wrap((req) => {
    const cs = req.body?.clientSeed;
    if (cs !== undefined && (typeof cs !== 'string' || !/^[\w-]{1,64}$/.test(cs))) throw new AppError('Client seed: 1-64 letters, digits, - or _');
    crash.settleExpired(db, req.user.id);
    return tx(db, () => fair.rotate(db, req.user.id, cs));
  }));

  // Games
  app.post('/api/games/roulette/bet', wrap((req) => rouletteTable.placeBet(req.user.id, req.body || {})));
  app.get('/api/games/crash', wrap((req) => crash.status(db, req.user.id)));
  app.post('/api/games/crash', wrap((req) => crash.start(db, req.user.id, req.body || {})));
  app.post('/api/games/crash/cashout', wrap((req) => crash.cashout(db, req.user.id, req.body || {})));
  app.get('/api/games/crash/:id', wrap((req) => crash.round(db, req.user.id, req.params.id)));
  // Long-poll: answers the moment the round crashes or auto-cashes (or after 20 s, then the client asks again).
  app.get('/api/games/crash/:id/wait', (req, res, next) => {
    try {
      const bet = crash.getBet(db, req.user.id, req.params.id);
      const ms = bet.status === 'active' ? Math.min(crash.msUntilDone(db, bet), 20_000) : 0;
      const t = setTimeout(() => {
        try { res.json(crash.round(db, req.user.id, req.params.id)); } catch (e) { next(e); }
      }, ms);
      res.on('close', () => clearTimeout(t));
    } catch (e) { next(e); }
  });
  app.post('/api/games/dice', wrap((req) => dice.play(db, req.user.id, req.body || {})));
  app.post('/api/games/plinko', wrap((req) => plinko.play(db, req.user.id, req.body || {})));
  app.post('/api/games/baccarat', wrap((req) => baccarat.play(db, req.user.id, req.body || {})));
  app.get('/api/games/blackjack', wrap((req) => ({ hand: blackjack.active(db, req.user.id) })));
  app.post('/api/games/blackjack/start', wrap((req) => blackjack.start(db, req.user.id, req.body || {})));
  app.post('/api/games/blackjack/action', wrap((req) => blackjack.action(db, req.user.id, req.body || {})));
  app.get('/api/bets', wrap((req) => db.prepare('SELECT id, game, amount, payout, nonce, result, created_at FROM bets WHERE user_id = ? ORDER BY id DESC LIMIT 30').all(req.user.id)
    .map((b) => ({ ...b, result: JSON.parse(b.result) }))));

  // Wallet
  app.get('/api/wallet', wrap((req) => ({ transactions: ledger.history(db, req.user.id), deposits: wallet.listDeposits(req.user.id), withdrawals: wallet.listWithdrawals(req.user.id) })));
  app.post('/api/wallet/deposit', wrap((req) => wallet.requestDeposit(req.user.id, req.body || {})));
  app.post('/api/wallet/withdraw', wrap((req) => wallet.withdraw(req.user.id, req.body || {})));
  if (config.MODE === 'play') {
    // Play mode only: pretend the chain confirmed one of your pending deposits, through the real webhook code path.
    app.post('/api/dev/confirm-deposit', wrap((req) => {
      const d = db.prepare("SELECT * FROM deposits WHERE id = ? AND user_id = ? AND status = 'waiting'").get(Number(req.body?.id), req.user.id);
      if (!d) throw new AppError('No waiting deposit with that id', 404);
      const { body, headers } = payments.fakeDepositIpn(d.provider_id, d.id, d.coins_requested);
      return wallet.handleDepositWebhook(body, headers);
    }));
  }

  // Bonus
  app.get('/api/bonus', wrap((req) => bonus.status(db, req.user.id)));
  app.post('/api/bonus/forfeit', wrap((req) => tx(db, () => bonus.forfeit(db, req.user.id))));
  app.post('/api/bonus/welcome', wrap((req) => bonus.setWelcomeOptIn(db, req.user.id, !!req.body?.optIn)));

  // KYC (manual document review)
  app.get('/api/kyc', wrap((req) => kyc.status(req.user)));
  app.post('/api/kyc/documents', upload.single('file'), wrap((req) => kyc.upload(req.user, req.body?.docType, req.file)));
  app.delete('/api/kyc/documents/:id', wrap((req) => kyc.removeDocument(req.user, Number(req.params.id))));
  app.post('/api/kyc/submit', wrap((req) => kyc.submit(req.user)));

  // Admin
  const requireAdmin = (req, res, next) => (req.user.is_admin ? next() : next(new AppError('Admins only', 403)));
  app.use('/api/admin', requireAdmin);
  app.get('/api/admin/kyc', wrap(() => kyc.queue()));
  app.get('/api/admin/kyc/documents/:id', (req, res, next) => {
    try {
      const d = kyc.readDocument(Number(req.params.id));
      res.set({ 'Content-Type': d.mime, 'Content-Disposition': `inline; filename="${d.name}"`, 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" });
      res.send(d.data);
    } catch (e) { next(e); }
  });
  app.post('/api/admin/kyc/:userId', wrap((req) => kyc.review(req.user.id, Number(req.params.userId), req.body?.decision, req.body?.note)));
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
    if (Math.abs(cents) > 1_000_000_00) throw new AppError('Amount is too large');
    if (!reason) throw new AppError('Add a reason');
    const userId = Number(req.params.id);
    return tx(db, () => ({ balance: ledger.post(db, userId, 'admin_adjustment', cents, `admin:${req.user.id}: ${reason}`) }));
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
  app.get('/api/admin/withdrawals', wrap(() => db.prepare(`SELECT w.*, u.email, u.kyc_status FROM withdrawals w JOIN users u ON u.id = w.user_id
    WHERE w.status IN ('pending_review', 'processing') ORDER BY w.id`).all()));
  app.post('/api/admin/withdrawals/:id/approve', wrap((req) => wallet.processWithdrawal(Number(req.params.id))));
  app.post('/api/admin/withdrawals/:id/reject', wrap((req) => { wallet.reject(Number(req.params.id), req.body?.note); }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError) {
      const max = req.path === '/api/profile/avatar' ? `${config.avatar.maxBytes / 1024} KB` : '10 MB';
      err = new AppError(err.code === 'LIMIT_FILE_SIZE' ? `File is too large (max ${max})` : 'Upload failed');
    }
    if (!(err instanceof AppError)) console.error(err);
    res.status(err.status || 500).json({ error: err instanceof AppError ? err.message : 'Something went wrong' });
  });
  return app;
}

module.exports = { createApp };
