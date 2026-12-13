// Live chat beside every game. One room, kept in SQLite, pushed to browsers by long-poll (same as crash).
//
// Text is stored as the player typed it (minus control characters) and is NEVER turned into HTML on the
// server. The browser renders it with textContent, so markup in a message shows up as plain text.
//
// Message kinds:
//   user   - a logged-in player (post)
//   bot    - anything automated that speaks as a named character (postAs). The UI marks these.
//   system - announcements from the site itself (postAs with kind 'system'), e.g. big wins, jackpots
//
// Bots / feeds hook in with postAs() and onMessage(): see "Adding bots" in README.md.
const config = require('./config');
const security = require('./security');
const vip = require('./vip');
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY,
  user_id INTEGER REFERENCES users(id), -- NULL for bot and system messages
  kind TEXT NOT NULL DEFAULT 'user', -- user | bot | system
  name TEXT NOT NULL,
  avatar TEXT, -- avatar preset id
  text TEXT NOT NULL,
  deleted_by INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS chat_messages_user ON chat_messages(user_id, id);
CREATE TABLE IF NOT EXISTS chat_mutes (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  until INTEGER NOT NULL,
  reason TEXT,
  by_admin INTEGER NOT NULL
);
`;

const KINDS = new Set(['user', 'bot', 'system']);
// Control characters, zero-width / bidi tricks and other invisible characters used to dodge filters.
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁯﻿]/g;
const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]{2,}\.(com|net|org|io|gg|xyz|co|me|ru|info|biz|app|site|link|ly|to|tk|cc)\b)/i;

const displayName = (first, last) => `${first}${last ? ` ${last[0].toUpperCase()}.` : ''}`;

// Cleans a message. Returns the text to store, or throws a message for the player.
function clean(raw) {
  if (typeof raw !== 'string') throw new AppError('Type a message');
  const text = raw.normalize('NFC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (!text) throw new AppError('Type a message');
  if ([...text].length > config.chat.maxLength) throw new AppError(`Messages can be at most ${config.chat.maxLength} characters`);
  if (!config.chat.allowLinks && LINK.test(text)) throw new AppError('Links are not allowed in chat');
  return text;
}

function createChat(db, { now = () => Date.now() } = {}) {
  db.exec(SCHEMA);
  const c = () => config.chat;
  let version = 0;
  const waiters = new Set();
  const listeners = new Set();
  const viewers = new Map(); // key -> last seen (ms), for the "online" count
  let sincePrune = 0;

  const bump = () => { version++; for (const w of [...waiters]) w(); };
  function waitForChange(since, maxMs) {
    if (Number(since) !== version) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); waiters.delete(done); resolve(); };
      const t = setTimeout(done, maxMs);
      waiters.add(done);
    });
  }

  const view = (m, admin) => ({
    id: m.id, kind: m.kind, name: m.name, avatar: m.avatar, text: m.text, at: m.created_at,
    ...(m.kind === 'user' && m.user_admin ? { staff: true } : {}),
    ...(m.kind === 'user' && m.user_id ? { level: vip.levelFor(m.user_wagered || 0) } : {}),
    ...(admin && m.user_id ? { userId: m.user_id } : {}),
  });

  function insert({ userId = null, kind, name, avatar = null, text }) {
    const r = db.prepare('INSERT INTO chat_messages (user_id, kind, name, avatar, text, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, kind, name, avatar, text, now());
    const id = Number(r.lastInsertRowid);
    if (++sincePrune >= 200) {
      sincePrune = 0;
      db.prepare('DELETE FROM chat_messages WHERE id <= ?').run(id - c().keep);
    }
    bump();
    const msg = get(id);
    for (const fn of listeners) {
      try { fn(view(msg, false)); } catch (e) { console.error('chat listener failed', e); }
    }
    return view(msg, false);
  }

  function get(id) {
    return db.prepare(`SELECT m.*, u.is_admin AS user_admin, v.wagered AS user_wagered FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN user_vip v ON v.user_id = m.user_id WHERE m.id = ?`).get(id);
  }

  function mutedUntil(userId) {
    const m = db.prepare('SELECT until FROM chat_mutes WHERE user_id = ?').get(userId);
    return m && m.until > now() ? m.until : null;
  }

  // A logged-in player says something.
  function post(user, rawText) {
    if (!config.chat.enabled) throw new AppError('Chat is coming soon', 403);
    const text = clean(rawText);
    const until = mutedUntil(user.id);
    if (until) throw new AppError(`You are muted in chat until ${new Date(until).toISOString().slice(0, 16).replace('T', ' ')} UTC`, 403);
    const last = db.prepare("SELECT text, created_at FROM chat_messages WHERE user_id = ? ORDER BY id DESC LIMIT 1").get(user.id);
    if (last && now() - last.created_at < c().cooldownMs) throw new AppError('You are sending messages too fast', 429);
    if (last && last.text.toLowerCase() === text.toLowerCase() && now() - last.created_at < c().duplicateWindowMs) {
      throw new AppError('You just sent that', 429);
    }
    security.check(`chat:${user.id}`, c().perMinute, 60_000, 'You are sending messages too fast');
    const avatar = db.prepare('SELECT avatar_preset FROM user_profiles WHERE user_id = ?').get(user.id)?.avatar_preset || 'coin';
    return insert({ userId: user.id, kind: 'user', name: displayName(user.first_name, user.last_name), avatar, text });
  }

  // Hook for bots and site announcements. Skips the player rules (cooldown, mutes) but still cleans the text,
  // so a bot can never inject anything a player couldn't.
  function postAs({ name, text, kind = 'bot', avatar = null }) {
    if (!KINDS.has(kind) || kind === 'user') throw new Error('postAs kind must be bot or system');
    const n = String(name ?? '').replace(INVISIBLE, '').trim().slice(0, 32);
    if (!n) throw new Error('postAs needs a name');
    return insert({ kind, name: n, avatar: avatar && typeof avatar === 'string' ? avatar.slice(0, 32) : null, text: clean(text) });
  }

  // Called with every new message (after it is stored). Returns an unsubscribe function.
  function onMessage(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  function seen(key) {
    if (key) viewers.set(key, now());
  }
  function online() {
    const cutoff = now() - 60_000;
    for (const [k, t] of viewers) if (t < cutoff) viewers.delete(k);
    return viewers.size;
  }

  // Latest messages, oldest first. Admins also get user ids (for mute / delete).
  function state({ admin = false } = {}) {
    const rows = db.prepare(`SELECT m.*, u.is_admin AS user_admin, v.wagered AS user_wagered FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN user_vip v ON v.user_id = m.user_id
      WHERE m.deleted_by IS NULL ORDER BY m.id DESC LIMIT ?`).all(c().history).reverse();
    return { version, online: online(), messages: rows.map((m) => view(m, admin)) };
  }

  // Admin tools.
  function remove(id, adminId) {
    const r = db.prepare('UPDATE chat_messages SET deleted_by = ? WHERE id = ? AND deleted_by IS NULL').run(adminId, Number(id));
    if (!r.changes) throw new AppError('Message not found', 404);
    bump();
  }
  function mute(userId, minutes, reason, adminId) {
    const m = Number(minutes);
    if (!Number.isInteger(m) || m < 0 || m > c().maxMuteMinutes) throw new AppError(`Mute for 0-${c().maxMuteMinutes} minutes (0 unmutes)`);
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(Number(userId))) throw new AppError('User not found', 404);
    if (m === 0) { db.prepare('DELETE FROM chat_mutes WHERE user_id = ?').run(Number(userId)); return { until: null }; }
    const until = now() + m * 60_000;
    db.prepare(`INSERT INTO chat_mutes (user_id, until, reason, by_admin) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET until = excluded.until, reason = excluded.reason, by_admin = excluded.by_admin`)
      .run(Number(userId), until, String(reason || '').slice(0, 200) || null, adminId);
    return { until };
  }

  return {
    post, postAs, onMessage, state, remove, mute, mutedUntil, waitForChange, seen,
    touch: bump, // wake long-polling browsers without a new message (e.g. the rain entry count changed)
    get version() { return version; },
  };
}

module.exports = { createChat, clean };
