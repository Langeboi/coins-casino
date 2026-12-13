// Live updates between servers.
//
// Long-polling browsers (crash, coinflip, jackpot, chat) wait on a "feed": every change bumps the feed's version
// and wakes the requests waiting on it. With one server that is all in memory. With REDIS_URL set, a change on
// any server is published through Redis, so a browser waiting on server B wakes when a bet lands on server A.
// Versions come from one Redis counter per feed, so they mean the same thing on every server.
const redis = require('./redis');

const feeds = new Map(); // name -> Set(feed): every table that uses this feed name in this process
const topics = new Map(); // name -> Set(fn): other messages (new chat lines for chat.onMessage listeners)
let wired = false;
const CHANNEL = redis.key('bus');
const node = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

function wire() {
  if (wired || !redis.enabled()) return;
  wired = true;
  redis.subscribe(CHANNEL, (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'feed' && m.from !== node) for (const f of feeds.get(m.name) || []) f._remote(m.v);
    else if (m.t === 'topic' && m.from !== node) for (const fn of topics.get(m.name) || []) { try { fn(m.data); } catch (e) { console.error(`bus ${m.name} listener failed`, e); } }
  });
  // Catch up on versions after a (re)connect, so a server that just started doesn't hand out versions behind
  // the others.
  redis.onReady(() => { for (const set of feeds.values()) for (const f of set) f._sync(); });
}

// A change feed. Same interface the games used before (version, changed(), wait()).
function feed(name, { start = 1 } = {}) {
  wire();
  let version = start;
  const waiters = new Set();
  const wake = () => { for (const w of [...waiters]) w(); waiters.clear(); };
  const key = redis.key('feed', name);
  const f = {
    get version() { return version; },
    changed() {
      version++;
      wake();
      if (!redis.enabled()) return;
      // After the current synchronous code (and its database transaction) has finished, so another server that
      // wakes on this message reads the committed state.
      setImmediate(() => {
        redis.command((c) => c.incr(key)).then((v) => {
          if (v == null) return;
          if (v > version) version = v;
          redis.publish(CHANNEL, JSON.stringify({ t: 'feed', name, v, from: node }));
        });
      });
    },
    wait(since, maxMs) {
      if (Number(since) !== version) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => { clearTimeout(t); waiters.delete(done); resolve(); };
        const t = setTimeout(done, maxMs);
        t.unref?.();
        waiters.add(done);
      });
    },
    // A change on another server always wakes the waiters here. The version jumps to the shared counter, or by
    // one if this server is already past it (its own changes may not have reached Redis yet).
    _remote(v) { version = v > version ? v : version + 1; wake(); },
    _sync() { redis.command((c) => c.get(key)).then((v) => { if (v != null && Number(v) > version) { version = Number(v); wake(); } }); },
  };
  if (!feeds.has(name)) feeds.set(name, new Set());
  feeds.get(name).add(f);
  if (redis.enabled()) f._sync();
  return f;
}

// Fire-and-forget messages to the other servers (this server's own listeners are called by the caller).
function publish(name, data) {
  if (!redis.enabled()) return;
  setImmediate(() => redis.publish(CHANNEL, JSON.stringify({ t: 'topic', name, data, from: node })));
}
function on(name, fn) {
  wire();
  if (!topics.has(name)) topics.set(name, new Set());
  topics.get(name).add(fn);
  return () => topics.get(name).delete(fn);
}

module.exports = { feed, publish, on };
