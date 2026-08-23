/**
 * SQLite database initialization and migrations.
 *
 * @packageDocumentation
 */
import Database from "better-sqlite3";
import type { Database as DB } from "better-sqlite3";

export type { DB };

/**
 * Open (or create) a SQLite database file with WAL mode and foreign keys on.
 */
export function openDb(dbPath: string): DB {
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  // One fsync per commit is the wrong trade here. Indexing writes one
  // transaction per page, so a full rebuild of a large vault spends most of
  // its time waiting on the disk to confirm writes it can reconstruct anyway:
  // SQLite is the read model, and `index:rebuild` regenerates all of it from
  // Git. NORMAL under WAL is durable against a process crash and risks only
  // the last transactions if the machine loses power — which costs a rebuild
  // that is already the recovery procedure.
  db.pragma("synchronous = NORMAL");
  return db;
}

/**
 * Run all CREATE TABLE IF NOT EXISTS migrations.
 * Idempotent — safe to call on startup every time.
 */
/**
 * Add `column` to `table` when it is not already there.
 *
 * Idempotent and cheap: `PRAGMA table_info` on every open is a single read of
 * an already-cached schema. Kept separate from `schema_migrations` because an
 * additive column is safe to re-check rather than record.
 */
function addColumnIfMissing(
  db: DB,
  table: string,
  column: string,
  definition: string,
): void {
  const columns = db
    .prepare<[], { name: string }>(`PRAGMA table_info(${table})`)
    .all();
  if (columns.some((c) => c.name === column)) return;
  db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
}

export function runMigrations(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      transport TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      total_tokens_used INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      metadata TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS session_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      payload TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    );

    CREATE INDEX IF NOT EXISTS idx_session_events_session_id
      ON session_events(session_id, seq);

    CREATE TABLE IF NOT EXISTS decisions (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      patch_id TEXT NOT NULL,
      outcome TEXT NOT NULL,
      actor TEXT NOT NULL,
      reason TEXT NOT NULL,
      session_id TEXT,
      decided_at TEXT NOT NULL,
      policy_rule TEXT
    );

    -- Composite for the same reason as idx_patches_state_created: the only
    -- read filters by patch and orders by decision time.
    CREATE INDEX IF NOT EXISTS idx_decisions_patch_decided
      ON decisions(patch_id, decided_at);
    DROP INDEX IF EXISTS idx_decisions_patch_id;

    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      page_id TEXT NOT NULL,
      vault_path TEXT NOT NULL,
      statement TEXT NOT NULL,
      polarity TEXT NOT NULL DEFAULT 'asserted',
      confidence REAL NOT NULL DEFAULT 0.5,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_claims_page_id ON claims(page_id);

    CREATE TABLE IF NOT EXISTS patches (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      state TEXT NOT NULL,
      phase TEXT NOT NULL,
      op TEXT NOT NULL,
      target_path TEXT NOT NULL,
      proposed_content TEXT NOT NULL,
      base_content_hash TEXT,
      rationale TEXT NOT NULL,
      source_ids TEXT NOT NULL DEFAULT '[]',
      claim_ids TEXT NOT NULL DEFAULT '[]',
      workflow_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      commit_sha TEXT,
      rejection_reason TEXT,
      target_page_id TEXT
    );

    -- Composite, because every read of this table filters on state and then
    -- orders by created_at. A state-only index satisfied the filter and left
    -- SQLite sorting the matches in a temp B-tree, which at one patch per
    -- intake means sorting thousands of rows on every listing.
    CREATE INDEX IF NOT EXISTS idx_patches_state_created
      ON patches(state, created_at);
    DROP INDEX IF EXISTS idx_patches_state;

    CREATE TABLE IF NOT EXISTS sources (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      kind TEXT NOT NULL,
      uri TEXT NOT NULL,
      title TEXT,
      trust TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_sources_uri ON sources(uri);

    -- The "alex sources" listing reads newest-first with a LIMIT. Unindexed that is a full
    -- scan plus a sort of every row to return ten of them.
    CREATE INDEX IF NOT EXISTS idx_sources_created_at
      ON sources(created_at DESC);

    CREATE TABLE IF NOT EXISTS source_revisions (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      source_id TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      fetched_at TEXT NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      FOREIGN KEY (source_id) REFERENCES sources(id)
    );

    CREATE INDEX IF NOT EXISTS idx_source_revisions_hash
      ON source_revisions(content_hash);

    -- The child key of the foreign key above. Without it SQLite scans every
    -- revision to enforce the constraint whenever a source is deleted;
    -- session_events carries the equivalent index and gets a covering search.
    CREATE INDEX IF NOT EXISTS idx_source_revisions_source_id
      ON source_revisions(source_id);

    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      workflow_name TEXT NOT NULL,
      status TEXT NOT NULL,
      steps TEXT NOT NULL DEFAULT '[]',
      trigger_input TEXT,
      total_tokens_used INTEGER NOT NULL DEFAULT 0,
      total_cost_usd REAL NOT NULL DEFAULT 0,
      budget_usd REAL NOT NULL DEFAULT 0,
      session_id TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS content_blobs (
      content_hash TEXT PRIMARY KEY,
      raw_text TEXT NOT NULL,
      byte_size INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pages (
      rowid      INTEGER PRIMARY KEY AUTOINCREMENT,
      page_id    TEXT    UNIQUE NOT NULL,
      vault_path TEXT    NOT NULL,
      title      TEXT    NOT NULL,
      body       TEXT    NOT NULL,
      tags       TEXT    NOT NULL,
      kind       TEXT    NOT NULL,
      status     TEXT    NOT NULL,
      source_ids TEXT    NOT NULL,
      word_count INTEGER NOT NULL,
      updated_at TEXT    NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS pages_fts USING fts5(
      page_id UNINDEXED,
      title,
      body,
      tags,
      content='pages',
      content_rowid='rowid'
    );
  `);

  // `CREATE TABLE IF NOT EXISTS` is a no-op on a database that already has the
  // table, so a new column in the DDL above never reaches an existing vault —
  // every write then fails with "no such column". Columns added after a
  // release need an explicit ALTER. Patches live only in SQLite, so "delete
  // the database" is not a recovery here.
  addColumnIfMissing(db, "patches", "base_content_hash", "TEXT");

  const migrationName = "canonical_content_blobs_v1";
  const alreadyApplied = db
    .prepare<[string], { name: string }>(
      "SELECT name FROM schema_migrations WHERE name = ?",
    )
    .get(migrationName);
  if (alreadyApplied !== undefined) return;

  // Migrate pre-blob revisions once. The marker is inserted in the same
  // transaction, so an interrupted migration is retried instead of leaving
  // partially moved source content behind.
  db.transaction(() => {
    db.prepare(
      `INSERT OR IGNORE INTO content_blobs (content_hash, raw_text, byte_size)
       SELECT content_hash, raw_text, byte_size
       FROM source_revisions`,
    ).run();
    db.prepare(
      "UPDATE source_revisions SET raw_text = '' WHERE raw_text <> ''",
    ).run();
    db.prepare(
      "INSERT INTO schema_migrations (name, applied_at) VALUES (?, ?)",
    ).run(migrationName, new Date().toISOString());
  })();
}
