/**
 * SQLite-backed implementation of PatchStorePort.
 *
 * @packageDocumentation
 */
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { PatchId, KnowledgeState } from "@alexandria/domain";
import type { KnowledgePatch } from "@alexandria/contracts";
import type { PatchStorePort } from "@alexandria/application";
import type { DB } from "./db.js";
import { operationFailed } from "./operation-failed.js";

interface PatchRow {
  id: string;
  schema_version: number;
  state: string;
  phase: string;
  op: string;
  target_path: string;
  proposed_content: string;
  base_content_hash: string | null;
  rationale: string;
  source_ids: string;
  claim_ids: string;
  workflow_run_id: string | null;
  created_at: string;
  updated_at: string;
  commit_sha: string | null;
  rejection_reason: string | null;
  target_page_id: string | null;
}

function rowToPatch(row: PatchRow): KnowledgePatch {
  const base: KnowledgePatch = {
    id: row.id as PatchId,
    schemaVersion: 1,
    op: row.op as KnowledgePatch["op"],
    state: row.state as KnowledgeState,
    phase: row.phase as KnowledgePatch["phase"],
    targetPath: row.target_path,
    proposedContent: row.proposed_content,
    ...(row.base_content_hash !== null
      ? { baseContentHash: row.base_content_hash }
      : {}),
    rationale: row.rationale,
    sourceIds: JSON.parse(row.source_ids) as string[],
    claimIds: JSON.parse(row.claim_ids) as string[],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  if (row.workflow_run_id !== null) {
    (base as KnowledgePatch & { workflowRunId: string }).workflowRunId =
      row.workflow_run_id;
  }
  if (row.commit_sha !== null) {
    (base as KnowledgePatch & { commitSha: string }).commitSha = row.commit_sha;
  }
  if (row.rejection_reason !== null) {
    (base as KnowledgePatch & { rejectionReason: string }).rejectionReason =
      row.rejection_reason;
  }
  if (row.target_page_id !== null) {
    (base as KnowledgePatch & { targetPageId: string }).targetPageId =
      row.target_page_id;
  }

  return base;
}

export class SqlitePatchStore implements PatchStorePort {
  constructor(private readonly db: DB) {}

  async savePatch(patch: KnowledgePatch): Promise<Result<KnowledgePatch>> {
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO patches
            (id, schema_version, state, phase, op, target_path, proposed_content,
             base_content_hash, rationale, source_ids, claim_ids, workflow_run_id,
             created_at, updated_at, commit_sha, rejection_reason, target_page_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          patch.id,
          patch.schemaVersion,
          patch.state,
          patch.phase,
          patch.op,
          patch.targetPath,
          patch.proposedContent,
          patch.baseContentHash ?? null,
          patch.rationale,
          JSON.stringify(patch.sourceIds),
          JSON.stringify(patch.claimIds),
          patch.workflowRunId ?? null,
          patch.createdAt,
          patch.updatedAt,
          patch.commitSha ?? null,
          patch.rejectionReason ?? null,
          patch.targetPageId ?? null,
        );

      return this.getPatch(patch.id);
    } catch (e) {
      return operationFailed(
        "savePatch failed",
        e,
        ErrorCode.enum.PATCH_INVALID,
      );
    }
  }

  async getPatch(id: PatchId): Promise<Result<KnowledgePatch>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM patches WHERE id = ?")
        .get(id) as PatchRow | undefined;

      if (row === undefined) {
        return err(
          appError(ErrorCode.enum.PATCH_INVALID, `Patch ${id} not found`),
        );
      }
      return ok(rowToPatch(row));
    } catch (e) {
      return operationFailed(
        "getPatch failed",
        e,
        ErrorCode.enum.PATCH_INVALID,
      );
    }
  }

  async listPatchesByState(
    state: KnowledgeState,
  ): Promise<Result<KnowledgePatch[]>> {
    try {
      const rows = this.db
        .prepare(
          "SELECT * FROM patches WHERE state = ? ORDER BY created_at ASC",
        )
        .all(state) as PatchRow[];

      return ok(rows.map(rowToPatch));
    } catch (e) {
      return operationFailed(
        "listPatchesByState failed",
        e,
        ErrorCode.enum.PATCH_INVALID,
      );
    }
  }

  async updatePatchState(
    id: PatchId,
    state: KnowledgeState,
    update?: Partial<KnowledgePatch>,
    expectedState?: KnowledgeState,
  ): Promise<Result<KnowledgePatch>> {
    try {
      const existing = this.db
        .prepare("SELECT state FROM patches WHERE id = ?")
        .get(id) as { state: string } | undefined;

      if (existing === undefined) {
        return err(
          appError(ErrorCode.enum.PATCH_INVALID, `Patch ${id} not found`),
        );
      }

      const now = new Date().toISOString();
      const fields: string[] = ["state = ?", "updated_at = ?"];
      const values: unknown[] = [state, now];

      if (update !== undefined) {
        if (update.commitSha !== undefined) {
          fields.push("commit_sha = ?");
          values.push(update.commitSha);
        }
        if (update.rejectionReason !== undefined) {
          fields.push("rejection_reason = ?");
          values.push(update.rejectionReason);
        }
        if (update.proposedContent !== undefined) {
          fields.push("proposed_content = ?");
          values.push(update.proposedContent);
        }
      }

      values.push(id);
      // A concurrent decision may have moved the patch since the caller read
      // it: a terminal state is final, and with expectedState the update is a
      // compare-and-swap that only applies from that exact state.
      let where = "id = ? AND state NOT IN ('committed', 'rejected')";
      if (expectedState !== undefined) {
        where += " AND state = ?";
        values.push(expectedState);
      }
      const { changes } = this.db
        .prepare(`UPDATE patches SET ${fields.join(", ")} WHERE ${where}`)
        .run(...values);
      if (changes === 0) {
        const { state: current } = this.db
          .prepare("SELECT state FROM patches WHERE id = ?")
          .get(id) as { state: string };
        return err(
          appError(
            ErrorCode.enum.PATCH_INVALID,
            `Patch ${id} is '${current}', not open for this change`,
          ),
        );
      }

      return this.getPatch(id);
    } catch (e) {
      return operationFailed(
        "updatePatchState failed",
        e,
        ErrorCode.enum.PATCH_INVALID,
      );
    }
  }
}
