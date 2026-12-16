import type Database from "better-sqlite3";
import { EMBEDDINGS_TABLE } from "./embedding-table.js";
import { logger } from "./vector-errors.js";

export type EmbeddingIndexMeta = {
  model: string;
  dimensions: number;
  algorithm: string;
};

function ensureMetaTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS page_embedding_meta (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      model TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      algorithm TEXT NOT NULL
    );
  `);
}

function readMeta(db: Database.Database): EmbeddingIndexMeta | undefined {
  return db
    .prepare<[], EmbeddingIndexMeta>(
      "SELECT model, dimensions, algorithm FROM page_embedding_meta WHERE singleton = 1",
    )
    .get();
}

function writeMeta(db: Database.Database, meta: EmbeddingIndexMeta): void {
  db.prepare(
    `INSERT INTO page_embedding_meta (singleton, model, dimensions, algorithm)
     VALUES (1, ?, ?, ?)
     ON CONFLICT(singleton) DO UPDATE SET
       model = excluded.model,
       dimensions = excluded.dimensions,
       algorithm = excluded.algorithm`,
  ).run(meta.model, meta.dimensions, meta.algorithm);
}

function isStale(
  existing: EmbeddingIndexMeta | undefined,
  next: EmbeddingIndexMeta,
): boolean {
  return (
    existing !== undefined &&
    (existing.dimensions !== next.dimensions ||
      existing.model !== next.model ||
      existing.algorithm !== next.algorithm)
  );
}

/** On model/dim/algorithm mismatch, drops and recreates the vec table. */
export function prepareEmbeddingTable(
  db: Database.Database,
  meta: EmbeddingIndexMeta,
): void {
  ensureMetaTable(db);
  const existing = readMeta(db);
  const tableExists = db
    .prepare<[string], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
    )
    .get(EMBEDDINGS_TABLE);

  if (isStale(existing, meta) && tableExists) {
    logger.warn(
      { existing, next: meta },
      "Embedding index meta mismatch — rebuilding page_embeddings",
    );
    db.exec("DROP TABLE IF EXISTS page_embeddings");
  }

  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS page_embeddings USING vec0(
      page_id TEXT PRIMARY KEY,
      embedding float[${meta.dimensions}]
    )`,
  );
  writeMeta(db, meta);
}
