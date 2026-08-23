/**
 * SQLite adapters for the Alexandria knowledge platform.
 *
 * @packageDocumentation
 */
export { openDb, runMigrations } from "./db.js";
export { SqliteSessionStore } from "./session-store.js";
export { SqlitePatchStore } from "./patch-store.js";
export { SqliteSourceStore } from "./source-store.js";
export { SqliteDecisionStore } from "./decision-store.js";
export { SqliteClaimStore } from "./claim-store.js";
export { Fts5SearchIndex } from "./fts5-search.js";
export type { Fts5SearchOptions } from "./fts5-search.js";
export { loadSqliteVec, createPageEmbeddingIndex } from "./vector-index.js";
export type {
  PageEmbeddingIndex,
  SimilarHit,
  EmbeddingIndexMeta,
} from "./vector-index.js";
export { SqliteWorkflowRunStore } from "./workflow-run-store.js";
