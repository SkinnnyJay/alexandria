/**
 * sqlite-vec backed page embedding index.
 *
 * @packageDocumentation
 */
import type Database from "better-sqlite3";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import * as sqliteVec from "sqlite-vec";
import { deletePageEmbedding } from "./embedding-table.js";
import { lengthMismatch, logger, unavailable } from "./vector-errors.js";
import type { EmbeddingFilter, SimilarHit } from "./vector-search.js";
import { searchNearest, searchNearestFiltered } from "./vector-search.js";
import type { EmbeddingIndexMeta } from "./vector-table.js";
import { prepareEmbeddingTable } from "./vector-table.js";

export type { EmbeddingFilter, SimilarHit } from "./vector-search.js";
export type { EmbeddingIndexMeta } from "./vector-table.js";

/**
 * Load the sqlite-vec extension into an open better-sqlite3 database.
 * Returns a clear error Result on failure — never fakes success.
 */
export function loadSqliteVec(db: Database.Database): Result<void> {
  try {
    sqliteVec.load(db);
    return ok(undefined);
  } catch (e) {
    logger.error({ err: e }, "Failed to load sqlite-vec");
    return unavailable(`Failed to load sqlite-vec: ${String(e)}`);
  }
}

export interface PageEmbeddingIndex {
  readonly meta: EmbeddingIndexMeta;
  upsertEmbedding(pageId: string, embedding: number[]): Result<void>;
  deleteEmbedding(pageId: string): Result<void>;
  searchSimilar(queryEmbedding: number[], limit: number): Result<SimilarHit[]>;
  /** Exact metadata-filtered L2 search, retaining only the requested top results. */
  searchSimilarFiltered(
    queryEmbedding: number[],
    limit: number,
    filter: EmbeddingFilter,
  ): Result<SimilarHit[]>;
  clearAll(): Result<void>;
}

function upsert(
  db: Database.Database,
  dimensions: number,
  pageId: string,
  embedding: number[],
): Result<void> {
  try {
    if (embedding.length !== dimensions) {
      return lengthMismatch("Embedding", embedding.length, dimensions);
    }
    const vec = new Float32Array(embedding);
    deletePageEmbedding(db, pageId);
    db.prepare(
      "INSERT INTO page_embeddings(page_id, embedding) VALUES (?, ?)",
    ).run(pageId, vec);
    return ok(undefined);
  } catch (e) {
    logger.error({ err: e, pageId }, "Failed to upsert embedding");
    return unavailable(String(e));
  }
}

function remove(db: Database.Database, pageId: string): Result<void> {
  try {
    deletePageEmbedding(db, pageId);
    return ok(undefined);
  } catch (e) {
    logger.error({ err: e, pageId }, "Failed to delete embedding");
    return unavailable(String(e));
  }
}

function clear(db: Database.Database): Result<void> {
  try {
    db.exec("DELETE FROM page_embeddings");
    return ok(undefined);
  } catch (e) {
    logger.error({ err: e }, "Failed to clear page_embeddings");
    return err(appError(ErrorCode.enum.RETRIEVAL_REBUILD_FAILED, String(e)));
  }
}

/**
 * Ensure the page_embeddings vec0 table exists and return an index handle.
 * On model/dim/algorithm mismatch, drops and recreates the vec table.
 */
export function createPageEmbeddingIndex(
  db: Database.Database,
  meta: EmbeddingIndexMeta,
): Result<PageEmbeddingIndex> {
  const { dimensions } = meta;
  try {
    prepareEmbeddingTable(db, meta);
  } catch (e) {
    logger.error({ err: e, dimensions }, "Failed to create page_embeddings");
    return unavailable(
      `Failed to create page_embeddings vec0 table: ${String(e)}`,
    );
  }

  return ok({
    meta,
    upsertEmbedding: (pageId, embedding) =>
      upsert(db, dimensions, pageId, embedding),
    deleteEmbedding: (pageId) => remove(db, pageId),
    searchSimilar: (query, limit) =>
      searchNearest(db, dimensions, query, limit),
    searchSimilarFiltered: (query, limit, filter) =>
      searchNearestFiltered(db, dimensions, query, limit, filter),
    clearAll: () => clear(db),
  });
}
