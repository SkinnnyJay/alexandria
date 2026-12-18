/**
 * approveAndCommit: approve a staged patch then commit (single use-case for transports).
 *
 * If approve succeeds the Result is ok; the `commit` tag then says whether the
 * commit landed, was never requested, or was attempted and failed. A failed
 * commit does not roll back the approval.
 *
 * @packageDocumentation
 */
import type { AppError, Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import type { ApprovalActor, Decision } from "@alexandria/contracts";
import type { PatchId, SessionId } from "@alexandria/domain";
import type {
  PatchStorePort,
  KnowledgeWriterPort,
  KnowledgeVaultPort,
  SearchPort,
  DecisionStorePort,
} from "../ports.js";
import { approvePatch } from "./approve-patch.js";
import { commitPatch } from "./commit-patch.js";
import { COMMIT_STATUS } from "./commit-status.js";

export interface ApproveAndCommitPorts {
  patches: PatchStorePort;
  writer: KnowledgeWriterPort;
  vault: KnowledgeVaultPort;
  search: SearchPort;
  decisions?: DecisionStorePort;
}

export type ApproveAndCommitOutcome =
  | { status: "committed"; commitSha: string; indexWarning?: string }
  | { status: "skipped" }
  | { status: "failed"; error: AppError };

export interface ApproveAndCommitResult {
  decision: Decision;
  commit: ApproveAndCommitOutcome;
}

export async function approveAndCommit(
  id: PatchId,
  actor: ApprovalActor,
  reason: string,
  ports: ApproveAndCommitPorts,
  options: {
    sessionId?: SessionId;
    commit?: boolean;
    /** Recorded on the Decision when `actor` is "policy". */
    policyRule?: string;
  } = {},
): Promise<Result<ApproveAndCommitResult>> {
  const shouldCommit = options.commit !== false;
  const decisions = ports.decisions;

  const approveResult = await approvePatch(
    id,
    actor,
    reason,
    {
      patches: ports.patches,
      ...(decisions !== undefined
        ? { saveDecision: (d) => decisions.save(d) }
        : {}),
    },
    {
      ...(options.sessionId !== undefined
        ? { sessionId: options.sessionId }
        : {}),
      ...(options.policyRule !== undefined
        ? { policyRule: options.policyRule }
        : {}),
    },
  );
  if (!approveResult.ok) return approveResult;

  const decision = approveResult.value;

  if (!shouldCommit) {
    return ok({ decision, commit: { status: COMMIT_STATUS.skipped } });
  }

  const commitResult = await commitPatch(id, {
    patches: ports.patches,
    writer: ports.writer,
    vault: ports.vault,
    search: ports.search,
  });

  if (!commitResult.ok) {
    return ok({
      decision,
      commit: { status: COMMIT_STATUS.failed, error: commitResult.error },
    });
  }

  return ok({
    decision,
    commit: {
      status: COMMIT_STATUS.committed,
      commitSha: commitResult.value.commitSha,
      ...(commitResult.value.indexWarning !== undefined
        ? { indexWarning: commitResult.value.indexWarning }
        : {}),
    },
  });
}
