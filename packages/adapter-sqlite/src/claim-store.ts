/**
 * SQLite ClaimStore for vault-level contradiction detection.
 *
 * @packageDocumentation
 */
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultClaim } from "@alexandria/contracts";
import { VaultClaimSchema } from "@alexandria/contracts";
import type { ClaimId, PageId } from "@alexandria/domain";
import type { ClaimStorePort } from "@alexandria/application";
import type { Statement } from "better-sqlite3";
import type { DB } from "./db.js";

interface ClaimRow {
  id: string;
  schema_version: number;
  page_id: string;
  vault_path: string;
  statement: string;
  polarity: string;
  confidence: number;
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

const UPSERT_SQL = `INSERT OR REPLACE INTO claims
   (id, schema_version, page_id, vault_path, statement, polarity, confidence, created_at)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

export class SqliteClaimStore implements ClaimStorePort {
  // Compiled once: better-sqlite3 does not cache prepared statements.
  private readonly upsertStmt: Statement;

  constructor(private readonly db: DB) {
    this.upsertStmt = db.prepare(UPSERT_SQL);
  }

  private bind(claim: VaultClaim): void {
    this.upsertStmt.run(
      claim.id,
      claim.schemaVersion,
      claim.pageId,
      claim.vaultPath,
      claim.statement,
      claim.polarity,
      claim.confidence,
      claim.createdAt,
    );
  }

  async upsert(claim: VaultClaim): Promise<Result<VaultClaim>> {
    try {
      this.bind(claim);
      return ok(claim);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to upsert claim: ${msg}`,
        ),
      );
    }
  }

  async upsertMany(
    claims: VaultClaim[],
  ): Promise<Result<{ upserted: number }>> {
    try {
      const writeAll = this.db.transaction((batch: VaultClaim[]) => {
        for (const claim of batch) this.bind(claim);
      });
      writeAll(claims);
      return ok({ upserted: claims.length });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to upsert claims: ${msg}`,
        ),
      );
    }
  }

  async get(id: ClaimId): Promise<Result<VaultClaim>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM claims WHERE id = ?")
        .get(id) as ClaimRow | undefined;
      if (!row) {
        return err(
          appError(ErrorCode.enum.CLAIM_NOT_FOUND, `Claim not found: ${id}`),
        );
      }
      return ok(rowToClaim(row));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(ErrorCode.enum.INTERNAL_ERROR, `Failed to get claim: ${msg}`),
      );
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
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to list claims: ${msg}`,
        ),
      );
    }
  }

  async listAll(): Promise<Result<VaultClaim[]>> {
    try {
      const rows = this.db.prepare("SELECT * FROM claims").all() as ClaimRow[];
      return ok(rows.map(rowToClaim));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to list all claims: ${msg}`,
        ),
      );
    }
  }

  async deleteByPage(pageId: PageId): Promise<Result<void>> {
    try {
      this.db.prepare("DELETE FROM claims WHERE page_id = ?").run(pageId);
      return ok(undefined);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to delete claims: ${msg}`,
        ),
      );
    }
  }
}
