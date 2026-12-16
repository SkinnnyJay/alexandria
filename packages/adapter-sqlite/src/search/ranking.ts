import type { EmbeddingPort } from "@alexandria/application";
import type { RetrievalQuery, RetrievalResult } from "@alexandria/contracts";
import { DEFAULT_VECTOR_WEIGHT } from "@alexandria/domain";
import type { AppError } from "@alexandria/errors";
import { fuseRankedLists } from "@alexandria/retrieval";
import type Database from "better-sqlite3";
import type { PageEmbeddingIndex, SimilarHit } from "../vector-index.js";
import { buildResult, emptyResult } from "./hits.js";
import { logger } from "./logger.js";
import { boundQuery, sanitizeFtsQuery } from "./query.js";
import type { FtsRow } from "./rows.js";
import { selectFtsRows } from "./rows.js";

/** Each ranker over-fetches so fusion has candidates to choose from. */
const CANDIDATES_PER_RESULT = 2;

export interface SearchBackend {
  db: Database.Database;
  embedder: EmbeddingPort | undefined;
  vectorIndex: PageEmbeddingIndex | undefined;
  enableVector: boolean;
  vectorInitError: AppError | undefined;
}

interface Request {
  db: Database.Database;
  query: RetrievalQuery;
  ftsQuery: string | null;
  fetchLimit: number;
  start: number;
}

interface VectorRanker {
  embedder: EmbeddingPort;
  vectorIndex: PageEmbeddingIndex;
}

function rankById(ids: string[]): Array<{ id: string; rank: number }> {
  return ids.map((id, i) => ({ id, rank: i + 1 }));
}

function toRankMap(
  items: Array<{ id: string; rank: number }>,
): Map<string, number> {
  return new Map(items.map((item) => [item.id, item.rank]));
}

function fuse(
  request: Request,
  rows: FtsRow[],
  similar: SimilarHit[],
  usedVector: boolean,
): RetrievalResult {
  const { db, query, start } = request;
  const lexical = rankById(rows.map((row) => row.page_id));
  const vector = rankById(similar.map((h) => h.pageId));
  const weight = query.vectorWeight ?? DEFAULT_VECTOR_WEIGHT;
  return buildResult(db, {
    query,
    scores: fuseRankedLists(lexical, vector, weight),
    lexicalRankById: toRankMap(lexical),
    vectorRankById: toRankMap(vector),
    excerptById: new Map(rows.map((r) => [r.page_id, r.excerpt])),
    usedVector,
    start,
  });
}

function lexicalRows({ db, query, ftsQuery, fetchLimit }: Request): FtsRow[] {
  return ftsQuery ? selectFtsRows(db, query, ftsQuery, fetchLimit) : [];
}

function lexicalOnly(request: Request): RetrievalResult {
  if (!request.ftsQuery) return emptyResult(request.query, request.start);
  return fuse(request, lexicalRows(request), [], false);
}

function vectorRanker(
  backend: SearchBackend,
  query: RetrievalQuery,
): VectorRanker | undefined {
  const { embedder, vectorIndex, enableVector, vectorInitError } = backend;
  const weight = query.vectorWeight ?? DEFAULT_VECTOR_WEIGHT;
  if (!enableVector || weight <= 0 || vectorInitError !== undefined) {
    return undefined;
  }
  if (embedder === undefined || vectorIndex === undefined) return undefined;
  return { embedder, vectorIndex };
}

async function embedQuery(
  embedder: EmbeddingPort,
  text: string,
): Promise<number[] | undefined> {
  const embedded = await embedder.embed([text]);
  if (!embedded.ok) {
    logger.warn(
      { err: embedded.error },
      "Query embed failed — lexical fallback",
    );
    return undefined;
  }
  const vector = embedded.value.vectors[0];
  if (vector === undefined || vector.every((x) => x === 0)) {
    logger.warn("Empty/zero query embedding — lexical fallback");
    return undefined;
  }
  return vector;
}

/** Undefined means the vector side failed and the caller should degrade. */
async function nearestPages(
  { embedder, vectorIndex }: VectorRanker,
  { query, fetchLimit }: Request,
): Promise<SimilarHit[] | undefined> {
  const vector = await embedQuery(embedder, query.query);
  if (vector === undefined) return undefined;
  const hasFilters =
    (query.kinds?.length ?? 0) > 0 || (query.tags?.length ?? 0) > 0;
  const similar = hasFilters
    ? vectorIndex.searchSimilarFiltered(vector, fetchLimit, {
        ...(query.kinds !== undefined ? { kinds: query.kinds } : {}),
        ...(query.tags !== undefined ? { tags: query.tags } : {}),
      })
    : vectorIndex.searchSimilar(vector, fetchLimit);
  if (!similar.ok) {
    logger.warn({ err: similar.error }, "Vector KNN failed — lexical fallback");
    return undefined;
  }
  return similar.value;
}

export async function rankedSearch(
  backend: SearchBackend,
  rawQuery: RetrievalQuery,
  start: number,
): Promise<RetrievalResult> {
  const query = boundQuery(rawQuery);
  const request: Request = {
    db: backend.db,
    query,
    ftsQuery: sanitizeFtsQuery(query.query),
    fetchLimit: query.topK * CANDIDATES_PER_RESULT,
    start,
  };

  const ranker = vectorRanker(backend, query);
  if (ranker === undefined) {
    if (backend.enableVector && backend.vectorInitError !== undefined) {
      logger.warn(
        { err: backend.vectorInitError },
        "Degrading hybrid search to lexical",
      );
    }
    return lexicalOnly(request);
  }

  const rows = lexicalRows(request);
  const similar = await nearestPages(ranker, request);
  if (similar === undefined) return lexicalOnly(request);
  return fuse(request, rows, similar, similar.length > 0);
}
