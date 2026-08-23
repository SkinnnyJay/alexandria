/**
 * SQLite FTS5-backed implementation of SearchIndexPort.
 *
 * Uses an external-content FTS5 virtual table backed by the `pages` table.
 * Optionally fuses BM25 lexical ranks with sqlite-vec KNN via RRF.
 *
 * @packageDocumentation
 */
import Database from "better-sqlite3";
import { ok, err, appError } from "@alexandria/errors";
import type { Result, AppError } from "@alexandria/errors";
import {
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
  DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  MAX_EMBEDDING_INPUT_CHARS,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
  type PageId,
} from "@alexandria/domain";
import type {
  KnowledgePage,
  RetrievalQuery,
  RetrievalResult,
  RetrievalHit,
} from "@alexandria/contracts";
import type { EmbeddingPort } from "@alexandria/application";
import type { SearchIndexPort } from "@alexandria/retrieval";
import { fuseRankedLists } from "@alexandria/retrieval";
import { createLogger } from "@alexandria/observability";
import { runMigrations } from "./db.js";
import {
  loadSqliteVec,
  createPageEmbeddingIndex,
  type PageEmbeddingIndex,
} from "./vector-index.js";

const logger = createLogger("fts5-search");

type FtsRow = {
  page_id: string;
  rank: number;
  vault_path: string;
  title: string;
  excerpt: string;
  tags: string;
  source_ids: string;
  kind: string;
};

type PageMetaRow = {
  page_id: string;
  vault_path: string;
  title: string;
  body: string;
  tags: string;
  source_ids: string;
  kind: string;
};

const FTS_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "did",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "use",
  "uses",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

export type Fts5SearchOptions = {
  embedder?: EmbeddingPort;
  enableVector?: boolean;
  dimensions?: number;
};

export class Fts5SearchIndex implements SearchIndexPort {
  private readonly db: Database.Database;
  private readonly embedder: EmbeddingPort | undefined;
  private readonly enableVector: boolean;
  private readonly dimensions: number;
  private vectorIndex: PageEmbeddingIndex | undefined;
  private vectorInitError: AppError | undefined;

  /**
   * Prefer injecting a shared DB handle from the composition root.
   * A string path opens a dedicated connection (tests / standalone use).
   */
  constructor(
    dbOrPath: Database.Database | string = ":memory:",
    options?: Fts5SearchOptions,
  ) {
    if (typeof dbOrPath === "string") {
      this.db = new Database(dbOrPath);
      runMigrations(this.db);
      this.db.pragma("journal_mode = WAL");
    } else {
      this.db = dbOrPath;
    }

    this.enableVector = options?.enableVector ?? false;
    if (options?.embedder !== undefined) {
      this.embedder = options.embedder;
    }
    this.dimensions =
      options?.dimensions ??
      this.embedder?.dimensions ??
      DEFAULT_HASH_EMBEDDING_DIMENSIONS;

    if (this.enableVector || this.embedder !== undefined) {
      const loaded = loadSqliteVec(this.db);
      if (!loaded.ok) {
        this.vectorInitError = loaded.error;
        logger.warn(
          { err: loaded.error },
          "sqlite-vec unavailable — hybrid search will degrade to lexical",
        );
      } else {
        const embedder = this.embedder;
        const created = createPageEmbeddingIndex(this.db, {
          dimensions: this.dimensions,
          model: embedder?.model ?? "unknown",
          algorithm: embedder?.algorithm ?? "unknown",
        });
        if (!created.ok) {
          this.vectorInitError = created.error;
          logger.warn(
            { err: created.error },
            "page_embeddings init failed — hybrid search will degrade to lexical",
          );
        } else {
          this.vectorIndex = created.value;
        }
      }
    }
  }

  async index(page: KnowledgePage): Promise<Result<void>> {
    // Embed first when vector is on. On embed failure, degrade to FTS-only (keep lexical)
    // rather than failing the whole page index — hybrid can catch up on rebuild.
    let vector: number[] | undefined;
    if (
      this.embedder !== undefined &&
      this.vectorIndex !== undefined &&
      this.vectorInitError === undefined
    ) {
      const text = `${page.title}\n${page.body.slice(0, MAX_EMBEDDING_INPUT_CHARS)}`;
      const embedded = await this.embedder.embed([text]);
      if (!embedded.ok) {
        logger.warn(
          { err: embedded.error, pageId: page.id },
          "Embedding failed — indexing FTS only (vector degrade)",
        );
      } else if (embedded.value.vectors[0] === undefined) {
        logger.warn({ pageId: page.id }, "Empty embedding — indexing FTS only");
      } else {
        vector = embedded.value.vectors[0];
      }
    }

    try {
      const doIndex = this.db.transaction(() => {
        const existing = this.db
          .prepare<
            [string],
            {
              rowid: number;
              title: string;
              body: string;
              tags: string;
              page_id: string;
            }
          >(
            "SELECT rowid, page_id, title, body, tags FROM pages WHERE page_id = ?",
          )
          .get(page.id);

        if (existing) {
          // Delete the old FTS entry before updating the content row
          this.db
            .prepare(
              "INSERT INTO pages_fts(pages_fts, rowid, page_id, title, body, tags) VALUES('delete', ?, ?, ?, ?, ?)",
            )
            .run(
              existing.rowid,
              existing.page_id,
              existing.title,
              existing.body,
              existing.tags,
            );

          // Update the pages row (rowid is preserved by UPDATE)
          this.db
            .prepare(
              `UPDATE pages
               SET vault_path = ?, title = ?, body = ?, tags = ?,
                   kind = ?, status = ?, source_ids = ?, word_count = ?, updated_at = ?
               WHERE page_id = ?`,
            )
            .run(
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

          // Re-insert FTS with the same rowid
          this.db
            .prepare(
              "INSERT INTO pages_fts(rowid, page_id, title, body, tags) VALUES(?, ?, ?, ?, ?)",
            )
            .run(
              existing.rowid,
              page.id,
              page.title,
              page.body,
              JSON.stringify(page.tags),
            );
        } else {
          // Insert new pages row
          this.db
            .prepare(
              `INSERT INTO pages (page_id, vault_path, title, body, tags, kind, status, source_ids, word_count, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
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

          const row = this.db
            .prepare<[string], { rowid: number }>(
              "SELECT rowid FROM pages WHERE page_id = ?",
            )
            .get(page.id);
          if (row === undefined) {
            throw new Error(`Indexed page ${page.id} could not be read back`);
          }

          // Insert into FTS with the same rowid
          this.db
            .prepare(
              "INSERT INTO pages_fts(rowid, page_id, title, body, tags) VALUES(?, ?, ?, ?, ?)",
            )
            .run(
              row.rowid,
              page.id,
              page.title,
              page.body,
              JSON.stringify(page.tags),
            );
        }

        if (vector !== undefined && this.vectorIndex !== undefined) {
          const upserted = this.vectorIndex.upsertEmbedding(page.id, vector);
          if (!upserted.ok) {
            throw new Error(`Vector upsert failed: ${upserted.error.message}`);
          }
        }
      });

      doIndex();
      return ok(undefined);
    } catch (e) {
      logger.error({ err: e }, "Failed to index page");
      return err(appError("RETRIEVAL_INDEX_UNAVAILABLE", String(e)));
    }
  }

  async removeFromIndex(pageId: PageId): Promise<Result<void>> {
    try {
      const doRemove = this.db.transaction(() => {
        const row = this.db
          .prepare<
            [string],
            {
              rowid: number;
              page_id: string;
              title: string;
              body: string;
              tags: string;
            }
          >(
            "SELECT rowid, page_id, title, body, tags FROM pages WHERE page_id = ?",
          )
          .get(pageId);

        if (row) {
          this.db
            .prepare(
              "INSERT INTO pages_fts(pages_fts, rowid, page_id, title, body, tags) VALUES('delete', ?, ?, ?, ?, ?)",
            )
            .run(row.rowid, row.page_id, row.title, row.body, row.tags);
          this.db.prepare("DELETE FROM pages WHERE page_id = ?").run(pageId);
        }

        if (this.vectorIndex !== undefined) {
          const deleted = this.vectorIndex.deleteEmbedding(pageId);
          if (!deleted.ok) {
            throw new Error(deleted.error.message);
          }
        } else if (this.hasPageEmbeddingsTable()) {
          this.db
            .prepare("DELETE FROM page_embeddings WHERE page_id = ?")
            .run(pageId);
        }
      });

      doRemove();
      return ok(undefined);
    } catch (e) {
      logger.error({ err: e, pageId }, "Failed to remove page from index");
      return err(appError("RETRIEVAL_INDEX_UNAVAILABLE", String(e)));
    }
  }

  async search(query: RetrievalQuery): Promise<Result<RetrievalResult>> {
    const start = Date.now();
    try {
      const bounded = boundQuery(query);
      const ftsQuery = sanitizeFtsQuery(bounded.query);
      const topK = bounded.topK;
      const vectorWeight = bounded.vectorWeight ?? DEFAULT_VECTOR_WEIGHT;
      const hasFilters =
        (bounded.kinds !== undefined && bounded.kinds.length > 0) ||
        (bounded.tags !== undefined && bounded.tags.length > 0);

      const embedder = this.embedder;
      const vectorIndex = this.vectorIndex;
      const wantVector =
        this.enableVector &&
        vectorWeight > 0 &&
        embedder !== undefined &&
        vectorIndex !== undefined &&
        this.vectorInitError === undefined;
      const fetchLimit = topK * 2;

      if (!wantVector) {
        if (this.enableVector && this.vectorInitError !== undefined) {
          logger.warn(
            { err: this.vectorInitError },
            "Degrading hybrid search to lexical",
          );
        }
        if (!ftsQuery) {
          return ok({
            query: bounded.query,
            hits: [],
            totalFound: 0,
            durationMs: Date.now() - start,
            usedVector: false,
          });
        }
        return this.searchLexical(bounded, ftsQuery, fetchLimit, start);
      }

      const rows = ftsQuery
        ? this.selectFtsRows(bounded, ftsQuery, fetchLimit)
        : [];

      const lexicalItems = rows.map((row, i) => ({
        id: row.page_id,
        rank: i + 1,
      }));
      const excerptById = new Map(rows.map((r) => [r.page_id, r.excerpt]));
      const lexicalRankById = new Map(
        lexicalItems.map((item) => [item.id, item.rank]),
      );

      if (embedder === undefined || vectorIndex === undefined) {
        return this.searchLexical(bounded, ftsQuery ?? "", fetchLimit, start);
      }

      const embedded = await embedder.embed([bounded.query]);
      if (!embedded.ok) {
        logger.warn(
          { err: embedded.error },
          "Query embed failed — lexical fallback",
        );
        if (!ftsQuery) {
          return ok({
            query: bounded.query,
            hits: [],
            totalFound: 0,
            durationMs: Date.now() - start,
            usedVector: false,
          });
        }
        return this.searchLexical(bounded, ftsQuery, fetchLimit, start);
      }
      const queryVec = embedded.value.vectors[0];
      if (queryVec === undefined || isZeroVector(queryVec)) {
        logger.warn("Empty/zero query embedding — lexical fallback");
        if (!ftsQuery) {
          return ok({
            query: bounded.query,
            hits: [],
            totalFound: 0,
            durationMs: Date.now() - start,
            usedVector: false,
          });
        }
        return this.searchLexical(bounded, ftsQuery, fetchLimit, start);
      }

      const similar = hasFilters
        ? vectorIndex.searchSimilarFiltered(queryVec, fetchLimit, {
            ...(bounded.kinds !== undefined ? { kinds: bounded.kinds } : {}),
            ...(bounded.tags !== undefined ? { tags: bounded.tags } : {}),
          })
        : vectorIndex.searchSimilar(queryVec, fetchLimit);
      if (!similar.ok) {
        logger.warn(
          { err: similar.error },
          "Vector KNN failed — lexical fallback",
        );
        if (!ftsQuery) {
          return ok({
            query: bounded.query,
            hits: [],
            totalFound: 0,
            durationMs: Date.now() - start,
            usedVector: false,
          });
        }
        return this.searchLexical(bounded, ftsQuery, fetchLimit, start);
      }

      const vectorItems = similar.value.map((h, i) => ({
        id: h.pageId,
        rank: i + 1,
      }));
      const vectorRankById = new Map(
        similar.value.map((h, i) => [h.pageId, i + 1]),
      );
      const usedVector = similar.value.length > 0 && vectorWeight > 0;

      const scores = fuseRankedLists(lexicalItems, vectorItems, vectorWeight);

      return ok(
        this.buildHitsFromScores({
          query: bounded,
          scores,
          lexicalRankById,
          vectorRankById,
          excerptById,
          usedVector,
          start,
        }),
      );
    } catch (e) {
      logger.error({ err: e }, "FTS5 search failed");
      return err(appError("RETRIEVAL_INDEX_UNAVAILABLE", String(e)));
    }
  }

  private searchLexical(
    query: RetrievalQuery,
    ftsQuery: string,
    fetchLimit: number,
    start: number,
  ): Result<RetrievalResult> {
    const rows = this.selectFtsRows(query, ftsQuery, fetchLimit);

    // FTS5 rank is negative BM25 (lower = better). Assign lexical ranks 1, 2, 3…
    const lexicalItems = rows.map((row, i) => ({
      id: row.page_id,
      rank: i + 1,
    }));

    const scores = fuseRankedLists(
      lexicalItems,
      [],
      query.vectorWeight ?? DEFAULT_VECTOR_WEIGHT,
    );
    const lexicalRankById = new Map(
      lexicalItems.map((item) => [item.id, item.rank]),
    );
    const excerptById = new Map(rows.map((r) => [r.page_id, r.excerpt]));

    return ok(
      this.buildHitsFromScores({
        query,
        scores,
        lexicalRankById,
        vectorRankById: new Map(),
        excerptById,
        usedVector: false,
        start,
      }),
    );
  }

  /**
   * Apply lexical filters in SQLite. This avoids starving tag/kind searches
   * when relevant pages rank after an arbitrary in-memory over-fetch window.
   */
  private selectFtsRows(
    query: RetrievalQuery,
    ftsQuery: string,
    limit: number,
  ): FtsRow[] {
    const conditions = ["pages_fts MATCH ?"];
    const parameters: Array<string | number> = [ftsQuery];

    if (query.kinds !== undefined && query.kinds.length > 0) {
      conditions.push(`p.kind IN (${query.kinds.map(() => "?").join(",")})`);
      parameters.push(...query.kinds);
    }
    if (query.tags !== undefined) {
      for (const tag of query.tags) {
        conditions.push(
          "EXISTS (SELECT 1 FROM json_each(p.tags) WHERE json_each.value = ?)",
        );
        parameters.push(tag);
      }
    }
    parameters.push(limit);

    return this.db
      .prepare<Array<string | number>, FtsRow>(
        `SELECT
           pf.page_id,
           pf.rank,
           p.vault_path,
           p.title,
           snippet(pages_fts, -1, '', '', '...', 20) AS excerpt,
           p.tags,
           p.source_ids,
           p.kind
         FROM pages_fts pf
         JOIN pages p ON p.rowid = pf.rowid
         WHERE ${conditions.join(" AND ")}
         ORDER BY pf.rank
         LIMIT ?`,
      )
      .all(...parameters);
  }

  private buildHitsFromScores(args: {
    query: RetrievalQuery;
    scores: Map<string, number>;
    lexicalRankById: Map<string, number>;
    vectorRankById: Map<string, number>;
    excerptById: Map<string, string>;
    usedVector: boolean;
    start: number;
  }): RetrievalResult {
    const {
      query,
      scores,
      lexicalRankById,
      vectorRankById,
      excerptById,
      usedVector,
      start,
    } = args;

    const minScore = query.minScore ?? 0;
    const kindFilter =
      query.kinds !== undefined && query.kinds.length > 0
        ? new Set<string>(query.kinds)
        : undefined;
    const tagFilter =
      query.tags !== undefined && query.tags.length > 0
        ? query.tags
        : undefined;

    const pageIds = [...scores.keys()];
    const metaById = new Map<string, PageMetaRow>();
    if (pageIds.length > 0) {
      const placeholders = pageIds.map(() => "?").join(",");
      const metas = this.db
        .prepare<string[], PageMetaRow>(
          `SELECT page_id, vault_path, title, body, tags, source_ids, kind
           FROM pages
           WHERE page_id IN (${placeholders})`,
        )
        .all(...pageIds);
      for (const m of metas) metaById.set(m.page_id, m);
    }

    const hits: RetrievalHit[] = [];
    for (const pageId of pageIds) {
      const meta = metaById.get(pageId);
      if (meta === undefined) continue;

      if (kindFilter !== undefined && !kindFilter.has(meta.kind)) {
        continue;
      }

      const score = scores.get(pageId) ?? 0;
      if (score < minScore) continue;

      let tags: string[] = [];
      try {
        const parsed: unknown = JSON.parse(meta.tags);
        if (Array.isArray(parsed)) tags = parsed as string[];
      } catch {
        // ignore malformed tags
      }

      if (
        tagFilter !== undefined &&
        !tagFilter.every((t) => tags.includes(t))
      ) {
        continue;
      }

      let sourceIds: string[] = [];
      try {
        const parsed: unknown = JSON.parse(meta.source_ids);
        if (Array.isArray(parsed)) sourceIds = parsed as string[];
      } catch {
        // ignore malformed sourceIds
      }

      const excerpt =
        excerptById.get(pageId) ??
        (meta.body.length > 120 ? `${meta.body.slice(0, 120)}...` : meta.body);

      const hit: RetrievalHit = {
        pageId: pageId as PageId,
        vaultPath: meta.vault_path,
        title: meta.title,
        excerpt,
        score,
        tags,
        sourceIds,
      };
      const lexicalRank = lexicalRankById.get(pageId);
      if (lexicalRank !== undefined) {
        hit.lexicalRank = lexicalRank;
      }
      const vectorRank = vectorRankById.get(pageId);
      if (vectorRank !== undefined) {
        hit.vectorRank = vectorRank;
      }
      hits.push(hit);
    }

    hits.sort((a, b) => b.score - a.score);
    const topHits = hits.slice(0, query.topK);

    return {
      query: query.query,
      hits: topHits,
      totalFound: hits.length,
      durationMs: Date.now() - start,
      usedVector,
    };
  }

  /**
   * Drop all indexed pages (content + FTS). Used before a full vault reindex
   * so deleted pages do not linger as orphans.
   */
  async clearAll(): Promise<Result<void>> {
    try {
      const clear = this.db.transaction(() => {
        this.db.exec("DELETE FROM pages");
        // Rebuild empty FTS from empty content table
        this.db.exec("INSERT INTO pages_fts(pages_fts) VALUES('rebuild')");
      });
      clear();
    } catch (e) {
      logger.error({ err: e }, "Failed to clear search index");
      return err(appError("RETRIEVAL_REBUILD_FAILED", String(e)));
    }

    if (this.vectorIndex !== undefined) {
      return this.vectorIndex.clearAll();
    }
    if (this.hasPageEmbeddingsTable()) {
      try {
        this.db.exec("DELETE FROM page_embeddings");
      } catch (e) {
        logger.warn({ err: e }, "Failed to clear orphan page_embeddings");
      }
    }
    return ok(undefined);
  }

  private hasPageEmbeddingsTable(): boolean {
    const row = this.db
      .prepare<[string], { name: string }>(
        "SELECT name FROM sqlite_master WHERE type IN ('table','virtual') AND name = ?",
      )
      .get("page_embeddings");
    // sqlite-vec virtual tables may show as type 'table' depending on version
    if (row) return true;
    const any = this.db
      .prepare<[string], { name: string }>(
        "SELECT name FROM sqlite_master WHERE name = ?",
      )
      .get("page_embeddings");
    return any !== undefined;
  }

  async rebuild(): Promise<Result<{ indexed: number }>> {
    try {
      const doRebuild = this.db.transaction(() => {
        this.db.exec("INSERT INTO pages_fts(pages_fts) VALUES('rebuild')");
      });

      doRebuild();

      const countRow = this.db
        .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM pages")
        .get();
      if (countRow === undefined) {
        throw new Error("Could not count rebuilt search index pages");
      }

      return ok({ indexed: countRow.count });
    } catch (e) {
      logger.error({ err: e }, "FTS5 rebuild failed");
      return err(appError("RETRIEVAL_REBUILD_FAILED", String(e)));
    }
  }

  /** Close the underlying database connection. */
  close(): void {
    this.db.close();
  }
}

/**
 * Escape and sanitize a raw query string for FTS5 MATCH.
 * Returns null if the query is empty after sanitization.
 */
function sanitizeFtsQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Tokenize: split on punctuation and operators, keeping letters, digits and
  // hyphens. Join with AND so all significant terms must appear (any order).
  //
  // Split, not strip. Deleting internal punctuation welds the pieces together
  // — "AC/DC" becomes "acdc" — while FTS5's own tokenizer splits on the same
  // characters and indexes "ac" and "dc" separately. The welded token matches
  // nothing, and because the terms are AND-ed it takes the entire query to
  // zero hits rather than merely ranking worse.
  //
  // Unicode classes rather than \w, which is ASCII-only and would clip
  // "Paradestraße" to "parade" on the same principle.
  const words = trimmed
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((w) => w.length > 1 && !FTS_STOP_WORDS.has(w))
    .slice(0, 32);
  if (words.length === 0) return null;
  // Wrap each token to prevent FTS5 operator injection
  return words
    .map((w) => `"${w.replace(/"/g, '""').slice(0, 64)}"`)
    .join(" AND ");
}

function boundQuery(query: RetrievalQuery): RetrievalQuery {
  const rawTopK = query.topK ?? DEFAULT_SEARCH_TOP_K;
  const topK = Math.min(Math.max(1, rawTopK), MAX_SEARCH_TOP_K);
  const q =
    query.query.length > MAX_SEARCH_QUERY_CHARS
      ? query.query.slice(0, MAX_SEARCH_QUERY_CHARS)
      : query.query;
  return {
    ...query,
    query: q,
    topK,
  };
}

function isZeroVector(vec: number[]): boolean {
  for (const x of vec) {
    if (x !== 0) return false;
  }
  return true;
}
