import type { EmbeddingPort } from "@alexandria/application";
import type { AppError } from "@alexandria/errors";
import type Database from "better-sqlite3";
import type { PageEmbeddingIndex } from "../vector-index.js";
import { createPageEmbeddingIndex, loadSqliteVec } from "../vector-index.js";
import { logger } from "./logger.js";

const UNKNOWN = "unknown";

export interface VectorSetup {
  vectorIndex?: PageEmbeddingIndex;
  error?: AppError;
}

export function setUpVectorIndex(
  db: Database.Database,
  dimensions: number,
  embedder: EmbeddingPort | undefined,
): VectorSetup {
  const loaded = loadSqliteVec(db);
  if (!loaded.ok) {
    logger.warn(
      { err: loaded.error },
      "sqlite-vec unavailable — hybrid search will degrade to lexical",
    );
    return { error: loaded.error };
  }
  const created = createPageEmbeddingIndex(db, {
    dimensions,
    model: embedder?.model ?? UNKNOWN,
    algorithm: embedder?.algorithm ?? UNKNOWN,
  });
  if (!created.ok) {
    logger.warn(
      { err: created.error },
      "page_embeddings init failed — hybrid search will degrade to lexical",
    );
    return { error: created.error };
  }
  return { vectorIndex: created.value };
}
