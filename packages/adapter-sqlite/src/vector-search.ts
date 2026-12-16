import type Database from "better-sqlite3";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { allOf, metadataConditions } from "./sql.js";
import { lengthMismatch, logger, unavailable } from "./vector-errors.js";

export type SimilarHit = {
  pageId: string;
  distance: number;
};

export type EmbeddingFilter = {
  kinds?: string[];
  tags?: string[];
};

const QUERY_SUBJECT = "Query embedding";

export function searchNearest(
  db: Database.Database,
  dimensions: number,
  queryEmbedding: number[],
  limit: number,
): Result<SimilarHit[]> {
  try {
    if (queryEmbedding.length !== dimensions) {
      return lengthMismatch(QUERY_SUBJECT, queryEmbedding.length, dimensions);
    }
    const vec = new Float32Array(queryEmbedding);
    const rows = db
      .prepare<[Float32Array, number], { page_id: string; distance: number }>(
        `SELECT page_id, distance
         FROM page_embeddings
         WHERE embedding MATCH ?
           AND k = ?
         ORDER BY distance`,
      )
      .all(vec, limit);
    return ok(rows.map((r) => ({ pageId: r.page_id, distance: r.distance })));
  } catch (e) {
    logger.error({ err: e }, "Vector KNN search failed");
    return unavailable(String(e));
  }
}

function l2Distance(stored: Buffer, query: number[]): number {
  const embedding = new Float32Array(
    stored.buffer,
    stored.byteOffset,
    stored.byteLength / Float32Array.BYTES_PER_ELEMENT,
  );
  let squaredDistance = 0;
  for (let i = 0; i < query.length; i++) {
    const delta = (embedding[i] ?? 0) - (query[i] ?? 0);
    squaredDistance += delta * delta;
  }
  return Math.sqrt(squaredDistance);
}

/** Keeps `best` sorted by distance and no longer than `limit`. */
function retain(best: SimilarHit[], hit: SimilarHit, limit: number): void {
  const insertionIndex = best.findIndex(
    (existing) => existing.distance > hit.distance,
  );
  best.splice(insertionIndex === -1 ? best.length : insertionIndex, 0, hit);
  if (best.length > limit) best.pop();
}

function filteredRows(db: Database.Database, filter: EmbeddingFilter) {
  const { conditions, parameters } = metadataConditions(filter);
  return db
    .prepare<string[], { page_id: string; embedding: Buffer }>(
      `SELECT e.page_id, e.embedding
       FROM page_embeddings e
       JOIN pages p ON p.page_id = e.page_id
       ${conditions.length > 0 ? `WHERE ${allOf(conditions)}` : ""}`,
    )
    .iterate(...parameters);
}

export function searchNearestFiltered(
  db: Database.Database,
  dimensions: number,
  queryEmbedding: number[],
  limit: number,
  filter: EmbeddingFilter,
): Result<SimilarHit[]> {
  if (queryEmbedding.length !== dimensions) {
    return lengthMismatch(QUERY_SUBJECT, queryEmbedding.length, dimensions);
  }
  try {
    const best: SimilarHit[] = [];
    for (const row of filteredRows(db, filter)) {
      const distance = l2Distance(row.embedding, queryEmbedding);
      retain(best, { pageId: row.page_id, distance }, limit);
    }
    return ok(best);
  } catch (e) {
    logger.error({ err: e }, "Filtered vector search failed");
    return unavailable(String(e));
  }
}
