// Support tickets: players open a ticket from the Help page, staff answer it from the admin area.
// A ticket is a small conversation. Status tells whose turn it is:
//   open     - waiting for staff (new ticket, or the player replied)
//   answered - staff replied, waiting for the player
//   closed   - done. Either side can close; a player reply reopens it.
// Text is stored as typed (minus control characters) and always rendered with textContent / escaped in the browser.
const { AppError } = require('./errors');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  subject TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', -- open | answered | closed
  user_unread INTEGER NOT NULL DEFAULT 0, -- staff replies the player hasn't opened yet
  assigned_to INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS support_tickets_user ON support_tickets(user_id, id);
CREATE INDEX IF NOT EXISTS support_tickets_status ON support_tickets(status, updated_at);
CREATE TABLE IF NOT EXISTS support_messages (
  id INTEGER PRIMARY KEY,
  ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  author_id INTEGER NOT NULL REFERENCES users(id),
  staff INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS support_messages_ticket ON support_messages(ticket_id, id);
`;

const CATEGORIES = ['account', 'deposit', 'withdrawal', 'verification', 'bonus', 'game', 'fairness', 'responsible', 'other'];
const MAX_OPEN = 5;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g;

function clean(s, min, max, what) {
  const t = String(s ?? '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim();
  if (t.length < min) throw new AppError(min > 1 ? `${what} needs at least ${min} characters` : `Write a ${what.toLowerCase()}`);
  if (t.length > max) throw new AppError(`${what} can be at most ${max.toLocaleString('en')} characters`);
  return t;
}

const staffName = (u) => `${u.first_name} (support)`;

function createSupport(db) {
  db.exec(SCHEMA);
  const ticketRow = (id) => db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(Number(id));
  const messages = (ticketId) => db.prepare(`SELECT m.id, m.staff, m.body, m.created_at, u.first_name, u.last_name
    FROM support_messages m JOIN users u ON u.id = m.author_id WHERE m.ticket_id = ? ORDER BY m.id`).all(ticketId)
    .map((m) => ({ id: m.id, staff: !!m.staff, body: m.body, at: m.created_at, name: m.staff ? staffName(m) : `${m.first_name} ${m.last_name}` }));
  const summary = (t) => ({ id: t.id, subject: t.subject, category: t.category, status: t.status, unread: t.user_unread, createdAt: t.created_at, updatedAt: t.updated_at });

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  function own(userId, id) {
    const t = ticketRow(id);
    if (!t || t.user_id !== userId) throw new AppError('Ticket not found', 404);
    return t;
  }

  return {
    CATEGORIES,

    create(user, body = {}) {
      const subject = clean(body.subject, 3, 120, 'Subject');
      const text = clean(body.message, 10, 4000, 'Message');
      const category = CATEGORIES.includes(body.category) ? body.category : 'other';
      return tx(() => {
        const open = db.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND status != 'closed'").get(user.id).n;
        if (open >= MAX_OPEN) throw new AppError(`You have ${open} open tickets. Reply to one of them, or close one first.`);
        const id = Number(db.prepare('INSERT INTO support_tickets (user_id, subject, category) VALUES (?, ?, ?)').run(user.id, subject, category).lastInsertRowid);
        db.prepare('INSERT INTO support_messages (ticket_id, author_id, staff, body) VALUES (?, ?, 0, ?)').run(id, user.id, text);
        return this.get(user.id, id);
      });
    },

    list(userId) {
      return db.prepare('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 50').all(userId).map(summary);
    },

    // Opening a ticket marks staff replies as read.
    get(userId, id) {
      const t = own(userId, id);
      if (t.user_unread) db.prepare('UPDATE support_tickets SET user_unread = 0 WHERE id = ?').run(t.id);
      return { ...summary({ ...t, user_unread: 0 }), messages: messages(t.id) };
    },

    reply(user, id, body = {}) {
      const text = clean(body.message, 1, 4000, 'Message');
      return tx(() => {
        const t = own(user.id, id);
        const n = db.prepare("SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id = ? AND staff = 0 AND created_at > datetime('now', '-1 hour')").get(t.id).n;
        if (n >= 20) throw new AppError('That is a lot of messages. Please wait for support to answer.');
        db.prepare('INSERT INTO support_messages (ticket_id, author_id, staff, body) VALUES (?, ?, 0, ?)').run(t.id, user.id, text);
        db.prepare("UPDATE support_tickets SET status = 'open', user_unread = 0, updated_at = datetime('now') WHERE id = ?").run(t.id);
        return this.get(user.id, t.id);
      });
    },

    close(userId, id) {
      const t = own(userId, id);
      db.prepare("UPDATE support_tickets SET status = 'closed', updated_at = datetime('now') WHERE id = ?").run(t.id);
      return this.get(userId, t.id);
    },

    unreadCount(userId) {
      return db.prepare('SELECT COALESCE(SUM(user_unread), 0) AS n FROM support_tickets WHERE user_id = ?').get(userId).n;
    },

    // ---------------------------------------------------------------- staff
    waitingCount() {
      return db.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'").get().n;
    },

    queue(view = 'open') {
      const where = view === 'all' ? '1' : view === 'answered' ? "t.status = 'answered'" : view === 'closed' ? "t.status = 'closed'" : "t.status = 'open'";
      const order = view === 'open' ? 't.updated_at ASC' : 't.updated_at DESC'; // oldest waiting first
      return db.prepare(`SELECT t.*, u.first_name, u.last_name, u.email, a.first_name AS assignee,
          (SELECT COUNT(*) FROM support_messages m WHERE m.ticket_id = t.id) AS messages,
          (SELECT body FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.id DESC LIMIT 1) AS last
        FROM support_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users a ON a.id = t.assigned_to
        WHERE ${where} ORDER BY ${order} LIMIT 100`).all()
        .map((t) => ({ ...summary(t), player: { id: t.user_id, name: `${t.first_name} ${t.last_name}`, email: t.email }, assignee: t.assignee, messages: t.messages, last: String(t.last || '').slice(0, 140) }));
    },

    adminGet(id) {
      const t = ticketRow(id);
      if (!t) throw new AppError('Ticket not found', 404);
      const u = db.prepare('SELECT id, first_name, last_name, email, balance, kyc_status, created_at FROM users WHERE id = ?').get(t.user_id);
      const recent = db.prepare("SELECT id, game, amount, payout, created_at FROM bets WHERE user_id = ? AND status = 'settled' ORDER BY id DESC LIMIT 5").all(t.user_id);
      return { ...summary(t), player: { id: u.id, name: `${u.first_name} ${u.last_name}`, email: u.email, balance: u.balance, kyc: u.kyc_status, memberSince: u.created_at }, recentBets: recent, messages: messages(t.id) };
    },

    // Staff reply. close: true answers and closes in one go.
    adminReply(admin, id, body = {}) {
      const text = clean(body.message, 1, 4000, 'Message');
      return tx(() => {
        const t = ticketRow(id);
        if (!t) throw new AppError('Ticket not found', 404);
        db.prepare('INSERT INTO support_messages (ticket_id, author_id, staff, body) VALUES (?, ?, 1, ?)').run(t.id, admin.id, text);
        db.prepare(`UPDATE support_tickets SET status = ?, user_unread = user_unread + 1, assigned_to = COALESCE(assigned_to, ?), updated_at = datetime('now') WHERE id = ?`)
          .run(body.close ? 'closed' : 'answered', admin.id, t.id);
        return this.adminGet(t.id);
      });
    },

    adminSetStatus(id, status) {
      if (!['open', 'answered', 'closed'].includes(status)) throw new AppError('Status must be open, answered or closed');
      const t = ticketRow(id);
      if (!t) throw new AppError('Ticket not found', 404);
      db.prepare("UPDATE support_tickets SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, t.id);
      return this.adminGet(t.id);
    },
  };
}

module.exports = { createSupport, CATEGORIES };
