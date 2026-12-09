const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const config = require('../config');

let sqlDb = null;
let SQLModule = null;
let initialized = false;
let dirty = false;

const BLOB_DB_PATH = 'amrita_tickets.sqlite';

function isBlobSyncEnabled() {
  return Boolean(process.env.VERCEL && (process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID));
}

async function streamToBuffer(stream) {
  const reader = stream.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

let persistTimer = null;
let persistPendingSince = 0;

/**
 * Synchronously writes the in-memory SQLite database atomically to disk.
 */
function persistNow() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persistPendingSince = 0;
  if (!sqlDb) return;
  dirty = true;
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const data = Buffer.from(sqlDb.export());
  const tmpPath = `${config.dbPath}.tmp`;
  fs.writeFileSync(tmpPath, data);
  try {
    fs.renameSync(tmpPath, config.dbPath);
  } catch (err) {
    // Windows EPERM/EBUSY fallback during rapid concurrent scanner writes
    if (err && (err.code === 'EPERM' || err.code === 'EBUSY')) {
      fs.copyFileSync(tmpPath, config.dbPath);
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    } else {
      throw err;
    }
  }
}

/**
 * Debounced disk persistence (200ms batch window, 1s max wait) so 700+ simultaneous
 * bookings coalesce into a handful of atomic disk writes instead of blocking the event loop.
 */
function persist() {
  if (!sqlDb) return;
  dirty = true;
  if (isBlobSyncEnabled()) {
    persistNow();
    return;
  }
  const now = Date.now();
  if (!persistPendingSince) persistPendingSince = now;
  if (now - persistPendingSince >= 1000) {
    persistNow();
    return;
  }
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      persistNow();
    } catch (err) {
      console.error('[DB] Deferred persist failed:', err.message);
    }
  }, 200);
  if (persistTimer.unref) persistTimer.unref();
}

process.on('beforeExit', () => {
  if (persistTimer) persistNow();
});
process.on('SIGTERM', () => {
  if (persistTimer) persistNow();
  process.exit(0);
});
process.on('SIGINT', () => {
  if (persistTimer) persistNow();
  process.exit(0);
});

/**
 * Applies schema & safe incremental column migrations to the currently loaded sqlDb.
 */
function applySchemaAndMigrations() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  sqlDb.exec(schemaSql);

  sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS admin_trusted_devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER NOT NULL,
      device_hash TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL DEFAULT 'Trusted Hardware',
      user_agent TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_used_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (admin_id) REFERENCES admins(id) ON DELETE CASCADE
    );
  `);

  sqlDb.exec(`
    CREATE TABLE IF NOT EXISTS admin_notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL DEFAULT 'seating_updated',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      club_id INTEGER DEFAULT NULL,
      event_id INTEGER DEFAULT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Database-level guard: never allow two active (non-cancelled) tickets with the same roll number or email for the same event
  try {
    sqlDb.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_unique_active_roll
        ON tickets(event_id, UPPER(roll_number)) WHERE status != 'cancelled';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_unique_active_email
        ON tickets(event_id, LOWER(email)) WHERE status != 'cancelled';
    `);
  } catch (_) {}

  const clubCols = all('PRAGMA table_info(clubs)').map((c) => c.name);
  const extraClubCols = [
    ['tagline', "TEXT DEFAULT ''"],
    ['logo_url', "TEXT DEFAULT ''"],
    ['faculty_advisor', "TEXT DEFAULT ''"],
    ['advisor_email', "TEXT DEFAULT ''"],
    ['department', "TEXT DEFAULT ''"],
    ['contact_phone', "TEXT DEFAULT ''"],
    ['meeting_venue', "TEXT DEFAULT ''"],
    ['founded_year', "TEXT DEFAULT ''"],
    ['instagram_url', "TEXT DEFAULT ''"],
    ['website_url', "TEXT DEFAULT ''"],
  ];
  for (const [col, def] of extraClubCols) {
    if (!clubCols.includes(col)) {
      sqlDb.run(`ALTER TABLE clubs ADD COLUMN ${col} ${def}`);
      dirty = true;
    }
  }

  const councilCols = all('PRAGMA table_info(council_members)').map((c) => c.name);
  if (!councilCols.includes('is_head')) {
    sqlDb.run('ALTER TABLE council_members ADD COLUMN is_head INTEGER NOT NULL DEFAULT 0');
    dirty = true;
  }

  const eventCols = all('PRAGMA table_info(events)').map((c) => c.name);
  if (!eventCols.includes('review_note')) {
    sqlDb.run("ALTER TABLE events ADD COLUMN review_note TEXT DEFAULT ''");
    dirty = true;
  }
  if (!eventCols.includes('reviewed_by')) {
    sqlDb.run("ALTER TABLE events ADD COLUMN reviewed_by TEXT DEFAULT ''");
    dirty = true;
  }
  if (!eventCols.includes('requires_qr')) {
    sqlDb.run('ALTER TABLE events ADD COLUMN requires_qr INTEGER NOT NULL DEFAULT 1');
    dirty = true;
  }
  if (!eventCols.includes('requires_seating')) {
    sqlDb.run('ALTER TABLE events ADD COLUMN requires_seating INTEGER NOT NULL DEFAULT 1');
    dirty = true;
  }
  if (!eventCols.includes('unlimited_capacity')) {
    sqlDb.run('ALTER TABLE events ADD COLUMN unlimited_capacity INTEGER NOT NULL DEFAULT 0');
    dirty = true;
  }
  if (!eventCols.includes('allowed_years')) {
    sqlDb.run("ALTER TABLE events ADD COLUMN allowed_years TEXT NOT NULL DEFAULT ''");
    dirty = true;
  }
  if (!eventCols.includes('is_compulsory')) {
    sqlDb.run('ALTER TABLE events ADD COLUMN is_compulsory INTEGER NOT NULL DEFAULT 0');
    dirty = true;
  }
  if (!eventCols.includes('compulsory_for')) {
    sqlDb.run("ALTER TABLE events ADD COLUMN compulsory_for TEXT NOT NULL DEFAULT ''");
    dirty = true;
  }
  if (!eventCols.includes('custom_place')) {
    sqlDb.run("ALTER TABLE events ADD COLUMN custom_place TEXT NOT NULL DEFAULT ''");
    dirty = true;
  }

  const userCols = all('PRAGMA table_info(users)').map((c) => c.name);
  if (!userCols.includes('department')) {
    sqlDb.run("ALTER TABLE users ADD COLUMN department TEXT NOT NULL DEFAULT ''");
    dirty = true;
  }

  const achCols = all('PRAGMA table_info(achievements)').map((c) => c.name);
  const achMigrations = [
    ['program', "ALTER TABLE achievements ADD COLUMN program TEXT DEFAULT ''"],
    ['month_label', "ALTER TABLE achievements ADD COLUMN month_label TEXT DEFAULT ''"],
    ['academic_year', "ALTER TABLE achievements ADD COLUMN academic_year TEXT DEFAULT ''"],
    ['grace_marks', "ALTER TABLE achievements ADD COLUMN grace_marks REAL NOT NULL DEFAULT 0"],
    ['status', "ALTER TABLE achievements ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'"],
    ['source', "ALTER TABLE achievements ADD COLUMN source TEXT DEFAULT ''"],
  ];
  for (const [col, stmt] of achMigrations) {
    if (!achCols.includes(col)) {
      sqlDb.run(stmt);
      dirty = true;
    }
  }

  const seatsMeta = get("SELECT sql FROM sqlite_master WHERE type='table' AND name='seats'");
  if (seatsMeta?.sql && !seatsMeta.sql.includes("'faculty'")) {
    sqlDb.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE seats_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venue_id INTEGER NOT NULL,
        row_label TEXT NOT NULL,
        seat_number INTEGER NOT NULL,
        label TEXT NOT NULL,
        zone TEXT NOT NULL DEFAULT 'general' CHECK (zone IN ('general', 'male', 'female', 'vip', 'faculty')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
        FOREIGN KEY (venue_id) REFERENCES venues(id) ON DELETE CASCADE,
        UNIQUE (venue_id, label)
      );
      INSERT INTO seats_new SELECT * FROM seats;
      DROP TABLE seats;
      ALTER TABLE seats_new RENAME TO seats;
      CREATE INDEX IF NOT EXISTS idx_seats_venue ON seats(venue_id);

      CREATE TABLE event_seats_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id INTEGER NOT NULL,
        seat_id INTEGER NOT NULL,
        row_label TEXT NOT NULL,
        seat_number INTEGER NOT NULL,
        label TEXT NOT NULL,
        zone TEXT NOT NULL DEFAULT 'general' CHECK (zone IN ('general', 'male', 'female', 'vip', 'faculty')),
        status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'booked', 'checked_in', 'disabled')),
        FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
        FOREIGN KEY (seat_id) REFERENCES seats(id) ON DELETE CASCADE,
        UNIQUE (event_id, seat_id)
      );
      INSERT INTO event_seats_new SELECT * FROM event_seats;
      DROP TABLE event_seats;
      ALTER TABLE event_seats_new RENAME TO event_seats;
      CREATE INDEX IF NOT EXISTS idx_event_seats_event_status ON event_seats(event_id, status);
      PRAGMA foreign_keys = ON;
    `);
    dirty = true;
  }

  for (const [key, val] of Object.entries(config.defaults)) {
    sqlDb.run(
      `INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)`,
      [key, String(val)]
    );
  }

  // Grace marks rules are defined directly by Super Admin / Student Council Head (no dummy/default rows seeded).

  // Seed default Student Affairs reporting checklist tasks if empty
  const taskCnt = get('SELECT COUNT(*) AS cnt FROM report_tasks')?.cnt || 0;
  if (taskCnt === 0) {
    const defaultTasks = [
      '2026–2027 Student Affairs achievements report',
      'Registrar presentation',
      'Monthly achievements summary',
    ];
    for (const t of defaultTasks) {
      sqlDb.run(`INSERT INTO report_tasks (title, status) VALUES (?, 'Not started')`, [t]);
    }
    dirty = true;
  }
}

/**
 * Pulls the latest shared SQLite database from private Vercel Blob before
 * handling a serverless API request so all Vercel containers share 1 state.
 */
async function syncFromBlob() {
  if (!isBlobSyncEnabled() || !SQLModule) return;
  try {
    const { get: blobGet } = await import('@vercel/blob');
    const result = await blobGet(BLOB_DB_PATH, { access: 'private', useCache: false });
    if (result && result.statusCode === 200 && result.stream) {
      const buf = await streamToBuffer(result.stream);
      if (buf.length > 0) {
        if (sqlDb) {
          try { sqlDb.close(); } catch (_) {}
        }
        sqlDb = new SQLModule.Database(buf);
        dirty = false;
        applySchemaAndMigrations();
      }
    }
  } catch (err) {
    console.warn('[Blob Sync] Read skipped:', err.message);
  }
}

/**
 * Uploads the updated SQLite database back to private Vercel Blob if any
 * write occurred during this request.
 */
async function flushToBlob() {
  if (!isBlobSyncEnabled() || !sqlDb || !dirty) return;
  try {
    const { put } = await import('@vercel/blob');
    const data = Buffer.from(sqlDb.export());
    await put(BLOB_DB_PATH, data, {
      access: 'private',
      allowOverwrite: true,
      addRandomSuffix: false,
      contentType: 'application/octet-stream',
    });
    dirty = false;
  } catch (err) {
    console.error('[Blob Sync] Flush failed:', err.message);
  }
}

/**
 * Converts rows returned by sql.js statement into plain JS objects.
 */
function all(sql, params = []) {
  const stmt = sqlDb.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) {
      rows.push(stmt.getAsObject());
    }
    return rows;
  } finally {
    stmt.free();
  }
}

function get(sql, params = []) {
  const rows = all(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function run(sql, params = [], { skipPersist = false } = {}) {
  sqlDb.run(sql, params);
  const lastRow = get('SELECT last_insert_rowid() AS id, changes() AS changes');
  if (!skipPersist) {
    persist();
  }
  return {
    lastInsertRowid: lastRow ? lastRow.id : 0,
    changes: lastRow ? lastRow.changes : 0,
  };
}

/**
 * Runs a synchronous callback inside a SQLite transaction and persists once
 * on commit. Guarantees atomic seat allocation and duplicate-check safety.
 */
function transaction(fn) {
  sqlDb.run('BEGIN TRANSACTION');
  try {
    const result = fn({
      all,
      get,
      run: (sql, params = []) => run(sql, params, { skipPersist: true }),
    });
    sqlDb.run('COMMIT');
    persist();
    return result;
  } catch (err) {
    try {
      sqlDb.run('ROLLBACK');
    } catch (_) {
      // ignore rollback errors if transaction wasn't active
    }
    throw err;
  }
}

/**
 * Helper to fetch all platform settings merged with defaults.
 */
function getSettings() {
  const rows = all('SELECT key, value FROM platform_settings');
  const map = { ...config.defaults };
  for (const row of rows) {
    map[row.key] = row.value;
  }
  return map;
}

function setSetting(key, value) {
  run(
    `INSERT INTO platform_settings (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
    [key, String(value ?? '')]
  );
}

/**
 * Generates row letters: 0 -> A, 25 -> Z, 26 -> AA, etc.
 */
function indexToRowLabel(index) {
  let label = '';
  let n = index;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

/**
 * Initializes sql.js, loads existing DB file if present, and applies schema.sql.
 */
async function initDatabase() {
  if (initialized) return;
  const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
  const wasmBinary = fs.readFileSync(wasmPath);
  SQLModule = await initSqlJs({ wasmBinary });
  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // On Vercel, try loading existing shared DB from private Blob first
  if (isBlobSyncEnabled()) {
    await syncFromBlob();
  }

  if (!sqlDb) {
    if (fs.existsSync(config.dbPath)) {
      const fileBuffer = fs.readFileSync(config.dbPath);
      sqlDb = new SQLModule.Database(fileBuffer);
    } else {
      sqlDb = new SQLModule.Database();
    }
  }

  applySchemaAndMigrations();

  // Upgrade old dark theme defaults to Warm Ivory & Amrita Crimson if unchanged
  sqlDb.run(`UPDATE platform_settings SET value = '#faf7f2' WHERE key = 'theme_bg' AND value = '#0b0f19'`);
  sqlDb.run(`UPDATE platform_settings SET value = '#a4123f' WHERE key = 'theme_primary' AND value = '#e11d48'`);
  sqlDb.run(`UPDATE platform_settings SET value = '#d98a18' WHERE key = 'theme_accent' AND value = '#f59e0b'`);
  sqlDb.run(`UPDATE platform_settings SET value = 'true' WHERE key = 'require_event_approval' AND value = 'false'`);

  persist();
  if (isBlobSyncEnabled()) {
    await flushToBlob();
  }
  initialized = true;
}

function exportDatabaseBuffer() {
  if (!sqlDb) return Buffer.alloc(0);
  return Buffer.from(sqlDb.export());
}

/**
 * Automated daily rolling backup & DB hygiene (keeps last 14 daily snapshots
 * in <dbDir>/backups and prunes expired password reset tokens so the app
 * runs cleanly for 5+ years without manual maintenance).
 */
function runDailyBackupAndMaintenance() {
  if (!sqlDb || process.env.VERCEL) return;
  try {
    // 1. Prune expired/used password reset tokens older than 7 days
    sqlDb.run(
      `DELETE FROM password_reset_tokens WHERE used = 1 OR datetime(expires_at) < datetime('now', '-7 days')`
    );

    // 2. Write today's snapshot if not already written
    const backupDir = path.join(path.dirname(config.dbPath), 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 10);
    const targetFile = path.join(backupDir, `amrita-backup-${stamp}.sqlite`);
    if (!fs.existsSync(targetFile)) {
      fs.writeFileSync(targetFile, Buffer.from(sqlDb.export()));
    }

    // 3. Keep only the 14 most recent daily backups so disk never fills up
    const files = fs
      .readdirSync(backupDir)
      .filter((f) => f.startsWith('amrita-backup-') && f.endsWith('.sqlite'))
      .sort()
      .reverse();
    for (const oldFile of files.slice(14)) {
      try { fs.unlinkSync(path.join(backupDir, oldFile)); } catch (_) {}
    }
  } catch (err) {
    console.warn('[Maintenance] Backup sweep warning:', err.message);
  }
}

module.exports = {
  initDatabase,
  syncFromBlob,
  flushToBlob,
  exportDatabaseBuffer,
  runDailyBackupAndMaintenance,
  isDirty: () => dirty,
  isBlobSyncEnabled,
  all,
  get,
  run,
  transaction,
  persist,
  getSettings,
  setSetting,
  indexToRowLabel,
};
