/**
 * SQLite-backed DecisionStore for audit trail of approve/reject.
 *
 * @packageDocumentation
 */
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { Decision } from "@alexandria/contracts";
import { DecisionSchema } from "@alexandria/contracts";
import type { DecisionId, PatchId } from "@alexandria/domain";
import type { DecisionStorePort } from "@alexandria/application";
import type { DB } from "./db.js";

interface DecisionRow {
  id: string;
  schema_version: number;
  patch_id: string;
  outcome: string;
  actor: string;
  reason: string;
  session_id: string | null;
  decided_at: string;
  policy_rule: string | null;
}

function rowToDecision(row: DecisionRow): Decision {
  return DecisionSchema.parse({
    id: row.id,
    schemaVersion: 1,
    patchId: row.patch_id,
    outcome: row.outcome,
    actor: row.actor,
    reason: row.reason,
    ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    decidedAt: row.decided_at,
    ...(row.policy_rule !== null ? { policyRule: row.policy_rule } : {}),
  });
}

export class SqliteDecisionStore implements DecisionStorePort {
  constructor(private readonly db: DB) {}

  async save(decision: Decision): Promise<Result<Decision>> {
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO decisions
           (id, schema_version, patch_id, outcome, actor, reason, session_id, decided_at, policy_rule)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          decision.id,
          decision.schemaVersion,
          decision.patchId,
          decision.outcome,
          decision.actor,
          decision.reason,
          decision.sessionId ?? null,
          decision.decidedAt,
          decision.policyRule ?? null,
        );
      return ok(decision);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to save decision: ${msg}`,
        ),
      );
    }
  }

  async get(id: DecisionId): Promise<Result<Decision>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM decisions WHERE id = ?")
        .get(id) as DecisionRow | undefined;
      if (!row) {
        return err(
          appError(ErrorCode.enum.INTERNAL_ERROR, `Decision not found: ${id}`),
        );
      }
      return ok(rowToDecision(row));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to get decision: ${msg}`,
        ),
      );
    }
  }

  async listByPatch(patchId: PatchId): Promise<Result<Decision[]>> {
    try {
      const rows = this.db
        .prepare(
          "SELECT * FROM decisions WHERE patch_id = ? ORDER BY decided_at",
        )
        .all(patchId) as DecisionRow[];
      return ok(rows.map(rowToDecision));
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          `Failed to list decisions: ${msg}`,
        ),
      );
    }
  }
}
