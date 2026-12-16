/**
 * SQLite-backed implementation of SourceStorePort.
 *
 * @packageDocumentation
 */
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { SourceId } from "@alexandria/domain";
import type { Source, SourceRevision } from "@alexandria/contracts";
import type { SourceStorePort } from "@alexandria/application";
import type { DB } from "./db.js";

interface SourceRow {
  id: string;
  schema_version: number;
  kind: string;
  uri: string;
  title: string | null;
  trust: string;
  tags: string;
  created_at: string;
  updated_at: string;
}

function rowToSource(row: SourceRow): Source {
  const base: Omit<Source, "title"> = {
    id: row.id as SourceId,
    schemaVersion: 1,
    kind: row.kind as Source["kind"],
    uri: row.uri,
    trust: row.trust as Source["trust"],
    tags: JSON.parse(row.tags) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (row.title !== null) {
    return { ...base, title: row.title };
  }
  return base;
}

export class SqliteSourceStore implements SourceStorePort {
  constructor(private readonly db: DB) {}

  async upsertSource(source: Source): Promise<Result<Source>> {
    try {
      this.db
        .prepare(
          `INSERT INTO sources
            (id, schema_version, kind, uri, title, trust, tags, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT DO UPDATE SET
             schema_version = excluded.schema_version,
             kind = excluded.kind,
             uri = excluded.uri,
             title = excluded.title,
             trust = excluded.trust,
             tags = excluded.tags,
             updated_at = excluded.updated_at`,
        )
        .run(
          source.id,
          source.schemaVersion,
          source.kind,
          source.uri,
          source.title ?? null,
          source.trust,
          JSON.stringify(source.tags),
          source.createdAt,
          source.updatedAt,
        );

      const row = this.db
        .prepare("SELECT * FROM sources WHERE uri = ?")
        .get(source.uri) as SourceRow | undefined;
      if (row === undefined) {
        return err(
          appError(
            ErrorCode.enum.SOURCE_NOT_FOUND,
            `Source for ${source.uri} not found after upsert`,
          ),
        );
      }
      return ok(rowToSource(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SOURCE_NOT_FOUND,
          `upsertSource failed: ${msg}`,
        ),
      );
    }
  }

  async getSource(id: SourceId): Promise<Result<Source>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM sources WHERE id = ?")
        .get(id) as SourceRow | undefined;

      if (row === undefined) {
        return err(
          appError(ErrorCode.enum.SOURCE_NOT_FOUND, `Source ${id} not found`),
        );
      }
      return ok(rowToSource(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(ErrorCode.enum.SOURCE_NOT_FOUND, `getSource failed: ${msg}`),
      );
    }
  }

  async findSourceByUri(uri: string): Promise<Result<Source | undefined>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM sources WHERE uri = ?")
        .get(uri) as SourceRow | undefined;

      if (row === undefined) {
        return ok(undefined);
      }
      return ok(rowToSource(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SOURCE_NOT_FOUND,
          `findSourceByUri failed: ${msg}`,
        ),
      );
    }
  }

  async listSources(limit = 100): Promise<Result<Source[]>> {
    try {
      const rows = this.db
        .prepare("SELECT * FROM sources ORDER BY created_at DESC LIMIT ?")
        .all(Math.max(1, Math.trunc(limit))) as SourceRow[];
      return ok(rows.map(rowToSource));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(ErrorCode.enum.SOURCE_NOT_FOUND, `listSources failed: ${msg}`),
      );
    }
  }

  async findByContentHash(
    hash: string,
  ): Promise<Result<SourceRevision | undefined>> {
    try {
      const row = this.db
        .prepare(
          `SELECT id, schema_version, source_id, raw_text, content_hash,
                  byte_size, fetched_at, metadata
           FROM source_revisions WHERE content_hash = ? LIMIT 1`,
        )
        .get(hash) as
        | {
            id: string;
            schema_version: number;
            source_id: string;
            raw_text: string;
            content_hash: string;
            byte_size: number;
            fetched_at: string;
            metadata: string;
          }
        | undefined;

      if (row === undefined) return ok(undefined);

      const blob = this.db
        .prepare("SELECT raw_text FROM content_blobs WHERE content_hash = ?")
        .get(hash) as { raw_text: string } | undefined;
      if (blob === undefined) {
        return err(
          appError(
            ErrorCode.enum.SOURCE_NOT_FOUND,
            `Canonical content blob for ${hash} was not found`,
          ),
        );
      }

      return ok({
        id: row.id as SourceRevision["id"],
        schemaVersion: 1,
        sourceId: row.source_id as SourceId,
        rawText: blob.raw_text,
        contentHash: row.content_hash,
        byteSize: row.byte_size,
        fetchedAt: row.fetched_at,
        metadata: JSON.parse(row.metadata) as Record<string, unknown>,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SOURCE_NOT_FOUND,
          `findByContentHash failed: ${msg}`,
        ),
      );
    }
  }

  async putRevision(revision: SourceRevision): Promise<Result<void>> {
    try {
      const save = this.db.transaction(() => {
        this.db
          .prepare(
            `INSERT INTO content_blobs (content_hash, raw_text, byte_size)
             VALUES (?, ?, ?)
             ON CONFLICT(content_hash) DO NOTHING`,
          )
          .run(revision.contentHash, revision.rawText, revision.byteSize);
        this.db
          .prepare(
            `INSERT INTO source_revisions
              (id, schema_version, source_id, raw_text, content_hash, byte_size, fetched_at, metadata)
             VALUES (?, ?, ?, '', ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               schema_version = excluded.schema_version,
               source_id = excluded.source_id,
               content_hash = excluded.content_hash,
               byte_size = excluded.byte_size,
               fetched_at = excluded.fetched_at,
               metadata = excluded.metadata`,
          )
          .run(
            revision.id,
            revision.schemaVersion,
            revision.sourceId,
            revision.contentHash,
            revision.byteSize,
            revision.fetchedAt,
            JSON.stringify(revision.metadata),
          );
      });
      save();
      return ok(undefined);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(ErrorCode.enum.SOURCE_NOT_FOUND, `putRevision failed: ${msg}`),
      );
    }
  }
}
