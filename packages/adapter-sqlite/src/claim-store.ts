/**
 * SQLite ClaimStore for vault-level contradiction (Sprint E3).
 *
 * @packageDocumentation
 */
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultClaim } from "@alexandria/contracts";
import { VaultClaimSchema } from "@alexandria/contracts";
import type { ClaimId, PageId } from "@alexandria/domain";
import type { ClaimStorePort } from "@alexandria/application";
import type { DB } from "./db.js";

interface ClaimRow {
  id: string;
  schema_version: number;
  page_id: string;
  vault_path: string;
  statement: string;
  polarity: string;
  confidence: number;
  span_start: number | null;
  span_end: number | null;
  source_ids: string;
  created_at: string;
}

function rowToClaim(row: ClaimRow): VaultClaim {
  return VaultClaimSchema.parse({
    id: row.id,
    schemaVersion: 1,
    pageId: row.page_id,
    vaultPath: row.vault_path,
    statement: row.statement,
    polarity: row.polarity,
    confidence: row.confidence,
    createdAt: row.created_at,
  });
}

export class SqliteClaimStore implements ClaimStorePort {
  constructor(private readonly db: DB) {}

  async upsert(claim: VaultClaim): Promise<Result<VaultClaim>> {
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO claims
           (id, schema_version, page_id, vault_path, statement, polarity, confidence, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          claim.id,
          claim.schemaVersion,
          claim.pageId,
          claim.vaultPath,
          claim.statement,
          claim.polarity,
          claim.confidence,
          claim.createdAt,
        );
      return ok(claim);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("INTERNAL_ERROR", `Failed to upsert claim: ${msg}`));
    }
  }

  async get(id: ClaimId): Promise<Result<VaultClaim>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM claims WHERE id = ?")
        .get(id) as ClaimRow | undefined;
      if (!row) {
        return err(appError("INTERNAL_ERROR", `Claim not found: ${id}`));
      }
      return ok(rowToClaim(row));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("INTERNAL_ERROR", `Failed to get claim: ${msg}`));
    }
  }

  async listByPage(pageId: PageId): Promise<Result<VaultClaim[]>> {
    try {
      const rows = this.db
        .prepare("SELECT * FROM claims WHERE page_id = ?")
        .all(pageId) as ClaimRow[];
      return ok(rows.map(rowToClaim));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("INTERNAL_ERROR", `Failed to list claims: ${msg}`));
    }
  }

  async listAll(): Promise<Result<VaultClaim[]>> {
    try {
      const rows = this.db.prepare("SELECT * FROM claims").all() as ClaimRow[];
      return ok(rows.map(rowToClaim));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("INTERNAL_ERROR", `Failed to list all claims: ${msg}`));
    }
  }

  async deleteByPage(pageId: PageId): Promise<Result<void>> {
    try {
      this.db.prepare("DELETE FROM claims WHERE page_id = ?").run(pageId);
      return ok(undefined);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("INTERNAL_ERROR", `Failed to delete claims: ${msg}`));
    }
  }
}
