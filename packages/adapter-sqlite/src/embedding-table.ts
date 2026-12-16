import type Database from "better-sqlite3";

export const EMBEDDINGS_TABLE = "page_embeddings";

export function deletePageEmbedding(
  db: Database.Database,
  pageId: string,
): void {
  db.prepare("DELETE FROM page_embeddings WHERE page_id = ?").run(pageId);
}
