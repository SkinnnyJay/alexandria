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
  return db;
}

/**
 * Run all CREATE TABLE IF NOT EXISTS migrations.
 * Idempotent — safe to call on startup every time.
 */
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

    CREATE INDEX IF NOT EXISTS idx_decisions_patch_id ON decisions(patch_id);

    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY,
      schema_version INTEGER NOT NULL,
      page_id TEXT NOT NULL,
      vault_path TEXT NOT NULL,
      statement TEXT NOT NULL,
      polarity TEXT NOT NULL DEFAULT 'asserted',
      confidence REAL NOT NULL DEFAULT 0.5,
      span_start INTEGER,
      span_end INTEGER,
      source_ids TEXT NOT NULL DEFAULT '[]',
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
      diff TEXT NOT NULL DEFAULT '',
      rationale TEXT NOT NULL,
      source_ids TEXT NOT NULL DEFAULT '[]',
      claim_ids TEXT NOT NULL DEFAULT '[]',
      workflow_run_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      commit_sha TEXT,
      rejection_reason TEXT,
      target_page_id TEXT,
      staging_path TEXT,
      content_hash TEXT,
      staged_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_patches_state ON patches(state);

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
}
