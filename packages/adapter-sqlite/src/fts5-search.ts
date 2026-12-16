/**
 * SQLite FTS5-backed implementation of SearchIndexPort.
 *
 * Uses an external-content FTS5 virtual table backed by the `pages` table.
 * Optionally fuses BM25 lexical ranks with sqlite-vec KNN via RRF.
 *
 * @packageDocumentation
 */
import type { EmbeddingPort } from "@alexandria/application";
import type {
  KnowledgePage,
  RetrievalQuery,
  RetrievalResult,
} from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";
import {
  DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  MAX_EMBEDDING_INPUT_CHARS,
} from "@alexandria/domain";
import type { AppError, Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { SearchIndexPort } from "@alexandria/retrieval";
import Database from "better-sqlite3";
import { runMigrations } from "./db.js";
import { logger } from "./search/logger.js";
import {
  deletePage,
  hasEmbeddingsTable,
  upsertPage,
} from "./search/page-writer.js";
import { rankedSearch } from "./search/ranking.js";
import { setUpVectorIndex } from "./search/vector-setup.js";
import type { PageEmbeddingIndex } from "./vector-index.js";

const REBUILD_FTS = "INSERT INTO pages_fts(pages_fts) VALUES('rebuild')";

export type Fts5SearchOptions = {
  embedder?: EmbeddingPort;
  enableVector?: boolean;
  dimensions?: number;
};

function openOwnDatabase(path: string): Database.Database {
  const db = new Database(path);
  runMigrations(db);
  db.pragma("journal_mode = WAL");
  return db;
}

function failed(code: ErrorCode, e: unknown): Result<never> {
  return err(appError(code, String(e)));
}

export class Fts5SearchIndex implements SearchIndexPort {
  private readonly db: Database.Database;
  private readonly embedder: EmbeddingPort | undefined;
  private readonly enableVector: boolean;
  private readonly vectorIndex: PageEmbeddingIndex | undefined;
  private readonly vectorInitError: AppError | undefined;

  /**
   * Prefer injecting a shared DB handle from the composition root.
   * A string path opens a dedicated connection (tests / standalone use).
   */
  constructor(
    dbOrPath: Database.Database | string = ":memory:",
    options?: Fts5SearchOptions,
  ) {
    this.db =
      typeof dbOrPath === "string" ? openOwnDatabase(dbOrPath) : dbOrPath;
    this.enableVector = options?.enableVector ?? false;
    this.embedder = options?.embedder;
    if (this.enableVector || this.embedder !== undefined) {
      const dimensions =
        options?.dimensions ??
        this.embedder?.dimensions ??
        DEFAULT_HASH_EMBEDDING_DIMENSIONS;
      const setup = setUpVectorIndex(this.db, dimensions, this.embedder);
      this.vectorIndex = setup.vectorIndex;
      this.vectorInitError = setup.error;
    }
  }

  // An embedding failure degrades to FTS-only instead of failing the page index.
  private async embedPage(page: KnowledgePage): Promise<number[] | undefined> {
    if (
      this.embedder === undefined ||
      this.vectorIndex === undefined ||
      this.vectorInitError !== undefined
    ) {
      return undefined;
    }
    const text = `${page.title}\n${page.body.slice(0, MAX_EMBEDDING_INPUT_CHARS)}`;
    const embedded = await this.embedder.embed([text]);
    if (!embedded.ok) {
      logger.warn(
        { err: embedded.error, pageId: page.id },
        "Embedding failed — indexing FTS only (vector degrade)",
      );
      return undefined;
    }
    const vector = embedded.value.vectors[0];
    if (vector === undefined) {
      logger.warn({ pageId: page.id }, "Empty embedding — indexing FTS only");
    }
    return vector;
  }

  async index(page: KnowledgePage): Promise<Result<void>> {
    const vector = await this.embedPage(page);
    try {
      const doIndex = this.db.transaction(() => {
        upsertPage(this.db, page);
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
      return failed(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, e);
    }
  }

  async removeFromIndex(pageId: PageId): Promise<Result<void>> {
    try {
      this.db.transaction(() =>
        deletePage(this.db, pageId, this.vectorIndex),
      )();
      return ok(undefined);
    } catch (e) {
      logger.error({ err: e, pageId }, "Failed to remove page from index");
      return failed(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, e);
    }
  }

  async search(query: RetrievalQuery): Promise<Result<RetrievalResult>> {
    const start = Date.now();
    try {
      return ok(
        await rankedSearch(
          {
            db: this.db,
            embedder: this.embedder,
            vectorIndex: this.vectorIndex,
            enableVector: this.enableVector,
            vectorInitError: this.vectorInitError,
          },
          query,
          start,
        ),
      );
    } catch (e) {
      logger.error({ err: e }, "FTS5 search failed");
      return failed(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, e);
    }
  }

  /**
   * Drop all indexed pages (content + FTS). Used before a full vault reindex
   * so deleted pages do not linger as orphans.
   */
  async clearAll(): Promise<Result<void>> {
    try {
      const clear = this.db.transaction(() => {
        this.db.exec("DELETE FROM pages");
        this.db.exec(REBUILD_FTS);
      });
      clear();
    } catch (e) {
      logger.error({ err: e }, "Failed to clear search index");
      return failed(ErrorCode.enum.RETRIEVAL_REBUILD_FAILED, e);
    }

    if (this.vectorIndex !== undefined) {
      return this.vectorIndex.clearAll();
    }
    if (hasEmbeddingsTable(this.db)) {
      try {
        this.db.exec("DELETE FROM page_embeddings");
      } catch (e) {
        logger.warn({ err: e }, "Failed to clear orphan page_embeddings");
      }
    }
    return ok(undefined);
  }

  async rebuild(): Promise<Result<{ indexed: number }>> {
    try {
      this.db.transaction(() => {
        this.db.exec(REBUILD_FTS);
      })();

      const countRow = this.db
        .prepare<[], { count: number }>("SELECT COUNT(*) AS count FROM pages")
        .get();
      if (countRow === undefined) {
        throw new Error("Could not count rebuilt search index pages");
      }

      return ok({ indexed: countRow.count });
    } catch (e) {
      logger.error({ err: e }, "FTS5 rebuild failed");
      return failed(ErrorCode.enum.RETRIEVAL_REBUILD_FAILED, e);
    }
  }

  /** Close the underlying database connection. */
  close(): void {
    this.db.close();
  }
}
