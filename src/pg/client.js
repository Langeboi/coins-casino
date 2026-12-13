// A synchronous Postgres database with the same surface as node:sqlite's DatabaseSync (prepare().get/all/run,
// exec, isTransaction, close), so the whole app runs on either database without being rewritten.
// Queries go to a worker thread that owns the connection; the main thread blocks on Atomics.wait until the
// answer arrives. Each query costs one network round trip, the same as an async driver, but the event loop
// waits for it. That is the trade-off that keeps every transaction synchronous (no await inside tx()), so the
// money code keeps the guarantees it was written with.
const path = require('node:path');
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const { translate, translateDdl, isDdl, splitStatements } = require('./translate');

const QUERY_TIMEOUT_MS = Number(process.env.PG_QUERY_TIMEOUT_MS) || 30_000;
// Every write transaction takes this cluster-wide lock first, so transactions on different servers run one
// at a time, exactly like SQLite's BEGIN IMMEDIATE did on one server. Reads never wait for it.
const TX_LOCK = 72_011_001;
const DDL_LOCK = 72_011_002;

class PgError extends Error {
  constructor(e, sql) {
    super(e.message);
    this.code = e.code;
    this.detail = e.detail;
    this.constraint = e.constraint;
    this.sql = sql;
  }
}

class SyncPgDatabase {
  constructor(url, { schema = 'public', appName = 'coins-casino' } = {}) {
    this.dialect = 'pg';
    this.schema = schema;
    this._depth = 0; // >0 while BEGIN ... COMMIT is open
    this._cache = new Map();
    this._idTables = null;
    this._flag = new SharedArrayBuffer(4);
    this._state = new Int32Array(this._flag);
    const { port1, port2 } = new MessageChannel();
    this._port = port1;
    this._worker = new Worker(path.join(__dirname, 'worker.js'), {
      workerData: { url, port: port2, flag: this._flag, searchPath: `${quoteIdent(schema)}, sqlite_compat, public`, appName },
      transferList: [port2],
    });
    this._worker.unref();
    this._call({ op: 'connect' });
  }

  get isTransaction() { return this._depth > 0; }
  get isOpen() { return !!this._worker; }

  _call(msg) {
    if (!this._worker) throw new Error('database is closed');
    Atomics.store(this._state, 0, 0);
    this._port.postMessage(msg);
    const r = Atomics.wait(this._state, 0, 0, QUERY_TIMEOUT_MS);
    if (r === 'timed-out') {
      // The query may still finish later; the connection is in an unknown state, so give up on this process.
      console.error(`FATAL: Postgres did not answer within ${QUERY_TIMEOUT_MS} ms`);
      process.exit(1);
    }
    const got = receiveMessageOnPort(this._port);
    if (!got) throw new Error('Postgres worker sent no answer');
    const out = got.message;
    if (out.error) {
      if (out.error.code === 'CONNECTION_LOST' || /Connection terminated|ECONNRESET|ECONNREFUSED/.test(out.error.message)) {
        console.error(`FATAL: ${out.error.message}`);
        if (this._depth === 0 && msg.op === 'connect') throw new PgError(out.error, msg.sql);
        process.exit(1);
      }
      throw new PgError(out.error, msg.sql);
    }
    return out;
  }

  _query(sql, params = []) { return this._call({ op: 'query', sql, params: params.map(toPg) }); }

  // Tables with an "id" column: INSERTs into them get RETURNING id, for run().lastInsertRowid.
  idTables() {
    if (!this._idTables) {
      this._idTables = new Set(this._query(`SELECT table_name FROM information_schema.columns WHERE table_schema = $1 AND column_name = 'id'`, [this.schema]).rows.map((r) => r.table_name));
    }
    return this._idTables;
  }

  columnsOf(table) {
    if (!this._cols) this._cols = new Map();
    let c = this._cols.get(table);
    if (!c) {
      c = new Set(this._query('SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2', [this.schema, table]).rows.map((r) => r.column_name));
      this._cols.set(table, c);
    }
    return c;
  }

  _schemaChanged() { this._idTables = null; this._cols = null; this._cache.clear(); }

  prepare(sql) {
    let t = this._cache.get(sql);
    if (!t) {
      t = translate(sql, this);
      this._cache.set(sql, t);
    }
    return new Statement(this, t);
  }

  // Runs one or more statements without parameters (schema, BEGIN / COMMIT, ...).
  exec(sql) {
    for (const stmt of splitStatements(sql)) this._execOne(stmt);
  }

  _execOne(stmt) {
    const s = stmt.trim();
    if (!s) return;
    const head = s.replace(/^(--[^\n]*\n|\s)+/g, '').toUpperCase();
    if (head.startsWith('PRAGMA')) return; // SQLite tuning, nothing to do here
    if (/^BEGIN\b/.test(head)) return this.begin();
    if (/^(COMMIT|END)\b/.test(head)) return this.commit();
    if (/^ROLLBACK\b(?!\s+TO)/.test(head)) return this.rollback();
    if (isDdl(head)) {
      const ddl = translateDdl(s);
      if (!ddl) return;
      // Several servers starting at once all create the same tables: let one at a time do it.
      if (this._depth === 0) {
        this._call({ op: 'exec', sql: `BEGIN; SELECT pg_advisory_xact_lock(${DDL_LOCK}); ${ddl}; COMMIT;` });
      } else {
        this._call({ op: 'exec', sql: ddl });
      }
      this._schemaChanged();
      return;
    }
    const t = translate(s, this);
    this._query(t.sql, []);
  }

  begin() {
    if (this._depth > 0) throw new Error('cannot start a transaction within a transaction');
    this._call({ op: 'exec', sql: `BEGIN; SELECT pg_advisory_xact_lock(${TX_LOCK});` });
    this._depth = 1;
  }
  commit() {
    if (this._depth === 0) throw new Error('cannot commit - no transaction is active');
    this._depth = 0;
    this._call({ op: 'exec', sql: 'COMMIT' });
  }
  rollback() {
    if (this._depth === 0) throw new Error('cannot rollback - no transaction is active');
    this._depth = 0;
    this._call({ op: 'exec', sql: 'ROLLBACK' });
  }

  // Raw Postgres access for code that knows it talks to Postgres (engine lock, migration script).
  pgQuery(sql, params = []) { return this._query(sql, params).rows; }
  pgExec(sql) { this._call({ op: 'exec', sql }); }

  close() {
    if (!this._worker) return;
    try { this._call({ op: 'close' }); } catch { /* already gone */ }
    this._worker.terminate();
    this._worker = null;
  }
}

class Statement {
  constructor(db, t) { this.db = db; this.t = t; }
  _run(params) {
    if (params.length !== this.t.params) throw new RangeError(`SQL expects ${this.t.params} parameters, got ${params.length}: ${this.t.source}`);
    return this.db._query(this.t.sql, params);
  }
  get(...params) { return this._run(params).rows[0]; }
  all(...params) { return this._run(params).rows; }
  iterate(...params) { return this._run(params).rows[Symbol.iterator](); }
  run(...params) {
    const r = this._run(params);
    if (this.t.ddl) this.db._schemaChanged();
    return { changes: r.rowCount ?? 0, lastInsertRowid: this.t.returningId ? (r.rows[0]?.id ?? 0) : 0 };
  }
}

function toPg(v) {
  if (v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  // SQLite binds NaN as NULL (a lookup by Number('junk') finds nothing); Postgres would reject the query.
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  if (v instanceof Uint8Array && !Buffer.isBuffer(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  return v;
}

function quoteIdent(s) { return `"${String(s).replace(/"/g, '""')}"`; }

module.exports = { SyncPgDatabase, TX_LOCK, quoteIdent };
