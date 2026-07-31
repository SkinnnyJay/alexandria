/**
 * SQLite-backed implementation of SourceStorePort.
 *
 * @packageDocumentation
 */
import { appError, err, ok } from "@alexandria/errors";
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
          `INSERT OR REPLACE INTO sources
            (id, schema_version, kind, uri, title, trust, tags, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

      return this.getSource(source.id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_NOT_FOUND", `upsertSource failed: ${msg}`));
    }
  }

  async getSource(id: SourceId): Promise<Result<Source>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM sources WHERE id = ?")
        .get(id) as SourceRow | undefined;

      if (row === undefined) {
        return err(appError("SOURCE_NOT_FOUND", `Source ${id} not found`));
      }
      return ok(rowToSource(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_NOT_FOUND", `getSource failed: ${msg}`));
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
      return err(appError("SOURCE_NOT_FOUND", `findSourceByUri failed: ${msg}`));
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

      return ok({
        id: row.id as SourceRevision["id"],
        schemaVersion: 1,
        sourceId: row.source_id as SourceId,
        rawText: row.raw_text,
        contentHash: row.content_hash,
        byteSize: row.byte_size,
        fetchedAt: row.fetched_at,
        metadata: JSON.parse(row.metadata) as Record<string, unknown>,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_NOT_FOUND", `findByContentHash failed: ${msg}`));
    }
  }

  async putRevision(revision: SourceRevision): Promise<Result<void>> {
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO source_revisions
            (id, schema_version, source_id, raw_text, content_hash, byte_size, fetched_at, metadata)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revision.id,
          revision.schemaVersion,
          revision.sourceId,
          revision.rawText,
          revision.contentHash,
          revision.byteSize,
          revision.fetchedAt,
          JSON.stringify(revision.metadata),
        );
      return ok(undefined);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_NOT_FOUND", `putRevision failed: ${msg}`));
    }
  }
}
