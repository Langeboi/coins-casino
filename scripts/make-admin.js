// Usage: node scripts/make-admin.js you@example.com
const config = require('../src/config');
const { openDb } = require('../src/db');
const email = process.argv[2];
if (!email) { console.error('Usage: node scripts/make-admin.js <email>'); process.exit(1); }
const r = openDb(config.DB_PATH).prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(email.toLowerCase());
console.log(r.changes ? `${email} is now an admin` : `No user with email ${email}`);
