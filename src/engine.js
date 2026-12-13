// The game engine: the loops that drive the shared games (Roulette, Mega Roulette, Crash, Jackpot), chat rain,
// wager races, the blockchain watcher and the play-mode bots. They must run in exactly one process, or two
// servers would each settle the same round.
//
// With SQLite (one server) this process always runs them. On Postgres every server competes for one advisory
// lock; whoever holds it is the leader and runs the loops, the others are standbys that only serve players.
// The lock lives on the server's database connection, so if the leader dies or loses the database, Postgres
// drops the lock and a standby takes over within ENGINE_POLL_MS (2 s by default). Rounds are stored in the
// database, so the new leader carries on with the round in progress.
//
// ENGINE=off keeps a server from ever leading (web-only node). ENGINE=auto (default) lets it compete.
const ENGINE_LOCK = 72_011_003;

function createEngine(db, { mode = process.env.ENGINE || 'auto', pollMs = Number(process.env.ENGINE_POLL_MS) || 2000, log = console.log } = {}) {
  const onLead = [];
  const onStop = [];
  let leader = false;
  let timer = null;

  function become() {
    leader = true;
    log(db.dialect === 'pg' ? 'Game engine: this server is the leader (runs the shared rounds).' : 'Game engine: running (single server).');
    for (const fn of onLead) { try { fn(); } catch (e) { console.error('engine start failed', e); } }
  }

  function tryLead() {
    if (leader || mode === 'off') return;
    if (db.dialect !== 'pg') return become();
    const got = db.pgQuery(`SELECT pg_try_advisory_lock(${ENGINE_LOCK}) AS ok`)[0].ok;
    if (got) become();
  }

  return {
    isLeader: () => leader,
    role: () => (leader ? 'leader' : mode === 'off' ? 'web-only' : 'standby'),
    onLeader(fn) { onLead.push(fn); if (leader) fn(); },
    onStop(fn) { onStop.push(fn); },
    start() {
      tryLead();
      if (!leader && mode !== 'off') {
        log('Game engine: standby (another server runs the shared rounds; this one takes over if it stops).');
        timer = setInterval(() => { try { tryLead(); } catch (e) { console.error('engine lock check failed', e); } if (leader) clearInterval(timer); }, pollMs);
        timer.unref?.();
      }
    },
    stop() {
      clearInterval(timer);
      if (!leader) return;
      for (const fn of onStop) { try { fn(); } catch (e) { console.error('engine stop failed', e); } }
      leader = false;
      if (db.dialect === 'pg' && db.isOpen) { try { db.pgQuery(`SELECT pg_advisory_unlock(${ENGINE_LOCK})`); } catch { /* connection gone: lock is gone too */ } }
    },
  };
}

module.exports = { createEngine };
