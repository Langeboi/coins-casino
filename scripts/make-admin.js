// Usage: node scripts/make-admin.js you@example.com
// Needs shell access to the server, on purpose: there is no way to become admin through the website.
// The new admin must turn on 2FA (profile page) before the admin area opens.
const os = require('node:os');
const config = require('../src/config');
const { openDb } = require('../src/db');
const audit = require('../src/audit');
const email = process.argv[2];
if (!email) { console.error('Usage: node scripts/make-admin.js <email>'); process.exit(1); }
const db = openDb(config.DB_PATH);
const u = db.prepare('SELECT id FROM users WHERE email = ?').get(email.toLowerCase());
if (!u) { console.log(`No user with email ${email}`); process.exit(1); }
db.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(u.id);
db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(u.id); // log in again, with 2FA
audit.log(db, { action: 'admin_granted', target: `user:${u.id}`, details: { via: 'make-admin script', osUser: os.userInfo().username } });
console.log(`${email} is now an admin. Log in again and turn on 2FA on your profile page to open the admin area.`);
