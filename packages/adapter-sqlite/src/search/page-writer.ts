import type { KnowledgePage } from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";
import type Database from "better-sqlite3";
import { deletePageEmbedding, EMBEDDINGS_TABLE } from "../embedding-table.js";
import type { PageEmbeddingIndex } from "../vector-index.js";

interface StoredPage {
  rowid: number;
  page_id: string;
  title: string;
  body: string;
  tags: string;
}

const INSERT_FTS =
  "INSERT INTO pages_fts(rowid, page_id, title, body, tags) VALUES(?, ?, ?, ?, ?)";

function findStored(
  db: Database.Database,
  pageId: string,
): StoredPage | undefined {
  return db
    .prepare<[string], StoredPage>(
      "SELECT rowid, page_id, title, body, tags FROM pages WHERE page_id = ?",
    )
    .get(pageId);
}

/** External-content FTS needs the old values to remove an entry. */
function deleteFtsEntry(db: Database.Database, stored: StoredPage): void {
  db.prepare(
    "INSERT INTO pages_fts(pages_fts, rowid, page_id, title, body, tags) VALUES('delete', ?, ?, ?, ?, ?)",
  ).run(stored.rowid, stored.page_id, stored.title, stored.body, stored.tags);
}

function insertFtsEntry(
  db: Database.Database,
  rowid: number,
  page: KnowledgePage,
): void {
  db.prepare(INSERT_FTS).run(
    rowid,
    page.id,
    page.title,
    page.body,
    JSON.stringify(page.tags),
  );
}

function updatePage(db: Database.Database, page: KnowledgePage): void {
  db.prepare(
    `UPDATE pages
     SET vault_path = ?, title = ?, body = ?, tags = ?,
         kind = ?, status = ?, source_ids = ?, word_count = ?, updated_at = ?
     WHERE page_id = ?`,
  ).run(
    page.vaultPath,
    page.title,
    page.body,
    JSON.stringify(page.tags),
    page.kind,
    page.status,
    JSON.stringify(page.sourceIds),
    page.wordCount,
    page.updatedAt,
    page.id,
  );
}

function insertPage(db: Database.Database, page: KnowledgePage): number {
  db.prepare(
    `INSERT INTO pages (page_id, vault_path, title, body, tags, kind, status, source_ids, word_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    page.id,
    page.vaultPath,
    page.title,
    page.body,
    JSON.stringify(page.tags),
    page.kind,
    page.status,
    JSON.stringify(page.sourceIds),
    page.wordCount,
    page.updatedAt,
  );
  const row = db
    .prepare<[string], { rowid: number }>(
      "SELECT rowid FROM pages WHERE page_id = ?",
    )
    .get(page.id);
  if (row === undefined) {
    throw new Error(`Indexed page ${page.id} could not be read back`);
  }
  return row.rowid;
}

/** Call inside a transaction: keeps `pages` and `pages_fts` in step. */
export function upsertPage(db: Database.Database, page: KnowledgePage): void {
  const existing = findStored(db, page.id);
  if (existing === undefined) {
    insertFtsEntry(db, insertPage(db, page), page);
    return;
  }
  // Delete the old FTS entry before updating the content row.
  deleteFtsEntry(db, existing);
  updatePage(db, page);
  // Re-insert FTS with the same rowid.
  insertFtsEntry(db, existing.rowid, page);
}

export function hasEmbeddingsTable(db: Database.Database): boolean {
  const row = db
    .prepare<[string], { name: string }>(
      "SELECT name FROM sqlite_master WHERE type IN ('table','virtual') AND name = ?",
    )
    .get(EMBEDDINGS_TABLE);
  if (row) return true;
  const any = db
    .prepare<[string], { name: string }>(
      "SELECT name FROM sqlite_master WHERE name = ?",
    )
    .get(EMBEDDINGS_TABLE);
  return any !== undefined;
}

/** Call inside a transaction. */
export function deletePage(
  db: Database.Database,
  pageId: PageId,
  vectorIndex: PageEmbeddingIndex | undefined,
): void {
  const stored = findStored(db, pageId);
  if (stored) {
    deleteFtsEntry(db, stored);
    db.prepare("DELETE FROM pages WHERE page_id = ?").run(pageId);
  }

  if (vectorIndex !== undefined) {
    const deleted = vectorIndex.deleteEmbedding(pageId);
    if (!deleted.ok) {
      throw new Error(deleted.error.message);
    }
  } else if (hasEmbeddingsTable(db)) {
    deletePageEmbedding(db, pageId);
  }
}
