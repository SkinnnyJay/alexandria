import { approveAndCommit } from "@alexandria/application";
import type { ApproveAndCommitResult } from "@alexandria/application";
import { ApprovalActor, KnowledgeState } from "@alexandria/contracts";
import type { PatchId } from "@alexandria/contracts";
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import {
  EXIT_FAILURE,
  orExit,
  parsePatchId,
  REASON_FLAG,
  TRANSPORT,
} from "../context.js";

const SHORT_SHA_CHARS = 8;

interface ApproveOutcome {
  patchId: PatchId;
  commit: ApproveAndCommitResult["commit"];
}

function approve(container: AlexandriaContainer, id: PatchId, reason: string) {
  return withSession(
    container.sessions,
    TRANSPORT,
    "patch:approve",
    { patchId: id, reason },
    async (sessionId): Promise<Result<ApproveOutcome>> => {
      const approved = await approveAndCommit(
        id,
        ApprovalActor.enum.human,
        reason,
        {
          patches: container.patches,
          writer: container.writer,
          vault: container.vault,
          search: container.search,
          decisions: container.decisions,
        },
        { sessionId, commit: true },
      );
      if (!approved.ok) return approved;
      return ok({ patchId: id, commit: approved.value.commit });
    },
    async (value, sessionId) => {
      await container.sessions.appendEvent(sessionId, {
        kind: "patch-approved",
        patchId: value.patchId,
        approver: ApprovalActor.enum.human,
      });
      if (value.commit.status === KnowledgeState.enum.committed) {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-committed",
          patchId: value.patchId,
          commitSha: value.commit.commitSha,
        });
      }
    },
  );
}

function reportCommit(commit: ApproveAndCommitResult["commit"]): void {
  if (commit.status !== KnowledgeState.enum.committed) {
    const detail =
      commit.status === "failed" ? commit.error.message : "commit skipped";
    console.warn(
      `⚠ Patch approved but not committed: Approved but commit failed: ${detail}`,
    );
    process.exit(EXIT_FAILURE);
  }
  console.warn(
    `✓ Patch committed: ${commit.commitSha.slice(0, SHORT_SHA_CHARS)}`,
  );
  if (commit.indexWarning) {
    console.warn(`⚠ ${commit.indexWarning}`);
  }
}

export function registerPatchApprove(context: CliContext): void {
  context.program
    .command("patch:approve <patchId>")
    .description("Approve a staged patch (commits it to the vault)")
    .option(REASON_FLAG, "Approval reason", "manual approval")
    .action(async (patchId: string, options: { reason: string }) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const id = parsePatchId(patchId);
      const result = await approve(container, id, options.reason);
      reportCommit(orExit(result, log).commit);
    });
}
