// Spots a server that is older than the code on disk. After `git pull` the browser loads the new pages
// straight from public/, but a server that wasn't restarted (pm2 still running, or a second `npm start`
// that failed with "address in use") keeps the old API, so newer games and pages break. The server
// fingerprints its own code at start, and /api/config reports `serverOutdated` once the files change, so
// the site can tell the admin to restart it. Browsers that get no `build` at all are talking to a
// server from before this check, which is outdated by definition.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..');
const DIRS = ['src', 'public'];

function fingerprint() {
  const h = crypto.createHash('sha256');
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|css|html)$/.test(e.name)) {
        const s = fs.statSync(p);
        h.update(`${path.relative(ROOT, p)}:${s.size}:${s.mtimeMs}\n`);
      }
    }
  };
  for (const d of DIRS) walk(path.join(ROOT, d));
  return h.digest('hex').slice(0, 12);
}

const startedWith = fingerprint();
let checkedAt = 0, outdated = false, warned = false;

// Cheap (a few dozen stats), and only re-checked every 30 s.
function status() {
  if (!outdated && Date.now() - checkedAt > 30_000) {
    checkedAt = Date.now();
    outdated = fingerprint() !== startedWith;
    if (outdated && !warned) {
      warned = true;
      console.warn('The code on disk changed since this server started. Restart it to load the new version (pm2: `pm2 restart coins`).');
    }
  }
  return { build: startedWith, serverOutdated: outdated };
}

module.exports = { status, fingerprint };
