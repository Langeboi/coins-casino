// Optional Redis connection (REDIS_URL). Used to share live updates (bus.js), rate limits (security.js) and the
// chat's online count between servers. Without REDIS_URL everything stays in this process, as before.
// Redis being down never breaks a request: commands resolve to null and callers fall back to local state.
let client = null;
let sub = null;
const handlers = new Map(); // channel -> Set(fn)
const readyFns = new Set();
let lastWarn = 0;

const url = () => process.env.REDIS_URL || '';
// Every key and channel starts with this, so one Redis can serve several sites (REDIS_PREFIX=casino by default).
// The test suite gives each test process its own prefix (REDIS_PREFIX_PER_PROCESS=1).
const prefix = `${process.env.REDIS_PREFIX || 'casino'}${process.env.REDIS_PREFIX_PER_PROCESS === '1' ? `-${process.pid}` : ''}`;
const key = (...parts) => [prefix, ...parts].join(':');
const enabled = () => !!url();

function warn(e) {
  const t = Date.now();
  if (t - lastWarn > 10_000) { lastWarn = t; console.warn(`Redis: ${e.message || e}`); }
}

function connect() {
  if (client || !enabled()) return;
  const { createClient } = require('redis');
  const opts = { url: url(), socket: { reconnectStrategy: (n) => Math.min(100 * 2 ** n, 5000) } };
  client = createClient(opts);
  client.on('error', warn);
  client.on('ready', () => { for (const fn of readyFns) { try { fn(); } catch (e) { warn(e); } } });
  // Redis never keeps the process alive on its own (the HTTP server does), so scripts and tests can exit.
  client.connect().then(() => client.unref()).catch(warn);
  sub = client.duplicate();
  sub.on('error', warn);
  sub.connect().then(() => {
    sub.unref();
    for (const ch of handlers.keys()) listen(ch);
  }).catch(warn);
}

function listen(ch) {
  sub.subscribe(ch, (msg) => { for (const fn of handlers.get(ch) || []) fn(msg); }).catch(warn);
}

// Runs fn(client) and resolves to its result, or null if Redis is off or failing.
function command(fn) {
  if (!enabled()) return Promise.resolve(null);
  connect();
  if (!client.isReady) return Promise.resolve(null);
  return Promise.resolve().then(() => fn(client)).catch((e) => { warn(e); return null; });
}

function publish(channel, msg) { return command((c) => c.publish(channel, msg)); }

function subscribe(channel, fn) {
  if (!enabled()) return;
  connect();
  const first = !handlers.has(channel);
  if (first) handlers.set(channel, new Set());
  handlers.get(channel).add(fn);
  if (first && sub.isReady) listen(channel);
}

function onReady(fn) { readyFns.add(fn); if (client?.isReady) fn(); }

// Resolves once connected (or after timeoutMs). Used at start-up and by tests.
function ready(timeoutMs = 5000) {
  if (!enabled()) return Promise.resolve(false);
  connect();
  const both = () => client.isReady && sub.isReady;
  return new Promise((resolve) => {
    const t0 = Date.now();
    const check = () => (both() ? resolve(true) : Date.now() - t0 > timeoutMs ? resolve(false) : setTimeout(check, 20));
    check();
  });
}

async function close() {
  const c = client, s = sub;
  client = null; sub = null;
  await Promise.all([c?.quit().catch(() => {}), s?.quit().catch(() => {})]);
}

module.exports = { key, enabled, command, publish, subscribe, onReady, ready, close };
