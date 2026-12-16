/**
 * sqlite-vec backed page embedding index.
 *
 * @packageDocumentation
 */
import type Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const logger = createLogger("vector-index");

export type SimilarHit = {
  pageId: string;
  distance: number;
};

export type EmbeddingFilter = {
  kinds?: string[];
  tags?: string[];
};

export type EmbeddingIndexMeta = {
  model: string;
  dimensions: number;
  algorithm: string;
};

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
    return err(
      appError(
        ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE,
        `Failed to load sqlite-vec: ${String(e)}`,
      ),
    );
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
  const row = db
    .prepare<[], { model: string; dimensions: number; algorithm: string }>(
      "SELECT model, dimensions, algorithm FROM page_embedding_meta WHERE singleton = 1",
    )
    .get();
  return row;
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
    ensureMetaTable(db);
    const existing = readMeta(db);
    const tableExists = db
      .prepare<[string], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
      )
      .get("page_embeddings");

    const mismatch =
      existing !== undefined &&
      (existing.dimensions !== meta.dimensions ||
        existing.model !== meta.model ||
        existing.algorithm !== meta.algorithm);

    if (mismatch && tableExists) {
      logger.warn(
        { existing, next: meta },
        "Embedding index meta mismatch — rebuilding page_embeddings",
      );
      db.exec("DROP TABLE IF EXISTS page_embeddings");
    }

    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS page_embeddings USING vec0(
        page_id TEXT PRIMARY KEY,
        embedding float[${dimensions}]
      )`,
    );
    writeMeta(db, meta);
  } catch (e) {
    logger.error({ err: e, dimensions }, "Failed to create page_embeddings");
    return err(
      appError(
        ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE,
        `Failed to create page_embeddings vec0 table: ${String(e)}`,
      ),
    );
  }

  return ok({
    meta,
    upsertEmbedding(pageId: string, embedding: number[]): Result<void> {
      try {
        if (embedding.length !== dimensions) {
          return err(
            appError(
              ErrorCode.enum.INVARIANT_VIOLATION,
              `Embedding length ${embedding.length} !== index dimensions ${dimensions}`,
            ),
          );
        }
        const vec = new Float32Array(embedding);
        db.prepare("DELETE FROM page_embeddings WHERE page_id = ?").run(pageId);
        db.prepare(
          "INSERT INTO page_embeddings(page_id, embedding) VALUES (?, ?)",
        ).run(pageId, vec);
        return ok(undefined);
      } catch (e) {
        logger.error({ err: e, pageId }, "Failed to upsert embedding");
        return err(
          appError(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, String(e)),
        );
      }
    },

    deleteEmbedding(pageId: string): Result<void> {
      try {
        db.prepare("DELETE FROM page_embeddings WHERE page_id = ?").run(pageId);
        return ok(undefined);
      } catch (e) {
        logger.error({ err: e, pageId }, "Failed to delete embedding");
        return err(
          appError(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, String(e)),
        );
      }
    },

    searchSimilar(
      queryEmbedding: number[],
      limit: number,
    ): Result<SimilarHit[]> {
      try {
        if (queryEmbedding.length !== dimensions) {
          return err(
            appError(
              ErrorCode.enum.INVARIANT_VIOLATION,
              `Query embedding length ${queryEmbedding.length} !== index dimensions ${dimensions}`,
            ),
          );
        }
        const vec = new Float32Array(queryEmbedding);
        const rows = db
          .prepare<
            [Float32Array, number],
            { page_id: string; distance: number }
          >(
            `SELECT page_id, distance
             FROM page_embeddings
             WHERE embedding MATCH ?
               AND k = ?
             ORDER BY distance`,
          )
          .all(vec, limit);
        return ok(
          rows.map((r) => ({ pageId: r.page_id, distance: r.distance })),
        );
      } catch (e) {
        logger.error({ err: e }, "Vector KNN search failed");
        return err(
          appError(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, String(e)),
        );
      }
    },

    searchSimilarFiltered(
      queryEmbedding: number[],
      limit: number,
      filter: EmbeddingFilter,
    ): Result<SimilarHit[]> {
      if (queryEmbedding.length !== dimensions) {
        return err(
          appError(
            ErrorCode.enum.INVARIANT_VIOLATION,
            `Query embedding length ${queryEmbedding.length} !== index dimensions ${dimensions}`,
          ),
        );
      }
      try {
        const conditions: string[] = [];
        const parameters: string[] = [];
        if (filter.kinds !== undefined && filter.kinds.length > 0) {
          conditions.push(
            `p.kind IN (${filter.kinds.map(() => "?").join(",")})`,
          );
          parameters.push(...filter.kinds);
        }
        if (filter.tags !== undefined) {
          for (const tag of filter.tags) {
            conditions.push(
              "EXISTS (SELECT 1 FROM json_each(p.tags) WHERE json_each.value = ?)",
            );
            parameters.push(tag);
          }
        }

        const rows = db
          .prepare<string[], { page_id: string; embedding: Buffer }>(
            `SELECT e.page_id, e.embedding
             FROM page_embeddings e
             JOIN pages p ON p.page_id = e.page_id
             ${conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : ""}`,
          )
          .iterate(...parameters);

        const best: SimilarHit[] = [];
        for (const row of rows) {
          const embedding = new Float32Array(
            row.embedding.buffer,
            row.embedding.byteOffset,
            row.embedding.byteLength / Float32Array.BYTES_PER_ELEMENT,
          );
          let squaredDistance = 0;
          for (let i = 0; i < dimensions; i++) {
            const delta = (embedding[i] ?? 0) - (queryEmbedding[i] ?? 0);
            squaredDistance += delta * delta;
          }
          const hit = {
            pageId: row.page_id,
            distance: Math.sqrt(squaredDistance),
          };
          const insertionIndex = best.findIndex(
            (existing) => existing.distance > hit.distance,
          );
          best.splice(
            insertionIndex === -1 ? best.length : insertionIndex,
            0,
            hit,
          );
          if (best.length > limit) best.pop();
        }
        return ok(best);
      } catch (e) {
        logger.error({ err: e }, "Filtered vector search failed");
        return err(
          appError(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, String(e)),
        );
      }
    },

    clearAll(): Result<void> {
      try {
        db.exec("DELETE FROM page_embeddings");
        return ok(undefined);
      } catch (e) {
        logger.error({ err: e }, "Failed to clear page_embeddings");
        return err(
          appError(ErrorCode.enum.RETRIEVAL_REBUILD_FAILED, String(e)),
        );
      }
    },
  });
}
