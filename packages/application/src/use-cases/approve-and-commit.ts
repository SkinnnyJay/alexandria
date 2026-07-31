/**
 * approveAndCommit: approve a staged patch then commit (single use-case for transports).
 *
 * If approve succeeds and commit fails, returns ok with committed:false so callers
 * can surface partial failure without rolling back the approval.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import type { Decision } from "@alexandria/contracts";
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

export interface ApproveAndCommitPorts {
  patches: PatchStorePort;
  writer: KnowledgeWriterPort;
  vault: KnowledgeVaultPort;
  search: SearchPort;
  decisions?: DecisionStorePort;
}

export type ApproveAndCommitResult =
  | {
      approved: true;
      committed: true;
      decision: Decision;
      commitSha: string;
      indexWarning?: string;
    }
  | {
      approved: true;
      committed: false;
      decision: Decision;
      commitError: string;
    };

export async function approveAndCommit(
  id: PatchId,
  actor: "human" | "policy",
  reason: string,
  ports: ApproveAndCommitPorts,
  options: { sessionId?: SessionId; commit?: boolean } = {},
): Promise<Result<ApproveAndCommitResult>> {
  const shouldCommit = options.commit !== false;

  const approveResult = await approvePatch(
    id,
    actor,
    reason,
    {
      patches: ports.patches,
      ...(ports.decisions !== undefined
        ? { saveDecision: (d) => ports.decisions!.save(d) }
        : {}),
    },
    options.sessionId !== undefined ? { sessionId: options.sessionId } : {},
  );
  if (!approveResult.ok) return approveResult;

  if (!shouldCommit) {
    return ok({
      approved: true,
      committed: false,
      decision: approveResult.value,
      commitError: "commit skipped",
    });
  }

  const commitResult = await commitPatch(id, {
    patches: ports.patches,
    writer: ports.writer,
    vault: ports.vault,
    search: ports.search,
  });

  if (!commitResult.ok) {
    return ok({
      approved: true,
      committed: false,
      decision: approveResult.value,
      commitError: commitResult.error.message,
    });
  }

  return ok({
    approved: true,
    committed: true,
    decision: approveResult.value,
    commitSha: commitResult.value.commitSha,
    ...(commitResult.value.indexWarning !== undefined
      ? { indexWarning: commitResult.value.indexWarning }
      : {}),
  });
}
