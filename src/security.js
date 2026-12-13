// HTTP-level protection: security headers, cross-site request blocking and rate limits.
const config = require('./config');
const { AppError } = require('./errors');

// ---------------------------------------------------------------- Headers
// script-src 'self' means no inline <script> and no onclick="" attributes: keep all JS in /public/*.js.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' data:${config.casino.imageOrigins.map((o) => ' ' + o).join('')}`,
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  // Slots / live games run in an iframe from the game aggregator (config.casino).
  `frame-src ${config.casino.frameOrigins.length ? config.casino.frameOrigins.join(' ') : "'none'"}`,
].join('; ');

function headers(req, res, next) {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  });
  if (config.PUBLIC_URL.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
  next();
}

// ---------------------------------------------------------------- CSRF
// Session cookies are SameSite=Strict already. On top of that, any state-changing API call must come from
// our own pages: browsers send Sec-Fetch-Site and Origin on every POST, so a cross-site form or fetch is refused.
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
function sameOrigin(req, res, next) {
  if (SAFE.has(req.method)) return next();
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return next(new AppError('Cross-site request blocked', 403));
  const origin = req.get('origin');
  if (origin) {
    const allowed = new Set([new URL(config.PUBLIC_URL).origin, `${req.protocol}://${req.get('host')}`]);
    if (!allowed.has(origin)) return next(new AppError('Cross-site request blocked', 403));
  }
  next();
}

// ---------------------------------------------------------------- Rate limits
// Fixed-window counters. In memory with one server. With REDIS_URL the counters live in Redis, so a limit counts
// requests across every server (otherwise 3 servers would allow 3x the limit). If Redis is down, the in-memory
// counters keep limiting per server.
const redis = require('./redis');
let epoch = '0'; // changed by reset() (tests) so shared counters start over too
const buckets = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k);
}, 60_000).unref();

function localHit(key, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) { b = { n: 0, shared: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  return b;
}

// One shared counter per key and window: INCR, and set the expiry when the window starts.
function sharedHit(key, windowMs) {
  const k = redis.key('rl', epoch, key, Math.floor(Date.now() / windowMs));
  return redis.command(async (c) => {
    const [n] = await c.multi().incr(k).pExpire(k, windowMs + 1000).exec();
    return Number(n);
  });
}

// Returns true when the action is allowed, false when over the limit. Synchronous: with Redis it also counts
// what the other servers saw, as of the last answer from Redis for this key.
function hit(key, max, windowMs) {
  const b = localHit(key, windowMs);
  if (redis.enabled()) sharedHit(key, windowMs).then((n) => { if (n != null && n > b.shared) b.shared = n; });
  return Math.max(b.n, b.shared) <= max;
}
function check(key, max, windowMs, message = 'Too many requests. Slow down and try again in a bit.') {
  if (!hit(key, max, windowMs)) throw new AppError(message, 429);
}

// Express middleware. keyFn(req) picks who is limited (IP, user id, email...).
function limit(name, max, windowMs, keyFn = (req) => req.ip) {
  const tooMany = () => new AppError('Too many requests. Slow down and try again in a bit.', 429);
  return (req, res, next) => {
    let key;
    try { key = `${name}:${keyFn(req)}`; } catch (e) { return next(e); }
    const b = localHit(key, windowMs);
    if (!redis.enabled()) return next(b.n <= max ? undefined : tooMany());
    sharedHit(key, windowMs).then((n) => {
      if (n == null) return next(b.n <= max ? undefined : tooMany()); // Redis unavailable: this server's count
      b.shared = Math.max(b.shared, n);
      next(n <= max ? undefined : tooMany());
    });
  };
}

const reset = () => { buckets.clear(); epoch = Math.random().toString(36).slice(2); }; // tests

module.exports = { headers, sameOrigin, limit, check, hit, reset, CSP };
