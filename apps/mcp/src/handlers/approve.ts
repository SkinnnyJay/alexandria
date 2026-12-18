import { approveAndCommit } from "@alexandria/application";
import type { ApproveAndCommitResult } from "@alexandria/application";
import { ApprovalActor, KnowledgeState, PatchId } from "@alexandria/contracts";
import { appError, ErrorCode, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { withSession } from "@alexandria/runtime";
import type { McpToolResult } from "../results.js";
import { errorContent, invalidPatchId, jsonResult } from "../results.js";
import { ApprovePatchInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { logger, TRANSPORT } from "../tool-call.js";

interface ApproveOutcome {
  decisionId: string;
  patchId: PatchId;
  commit: ApproveAndCommitResult["commit"];
}

async function approve(
  container: AlexandriaContainer,
  patchId: PatchId,
  input: ApprovePatchInput,
  sessionId: string,
): Promise<Result<ApproveOutcome>> {
  const approved = await approveAndCommit(
    patchId,
    ApprovalActor.enum.agent,
    input.reason,
    {
      patches: container.patches,
      writer: container.writer,
      vault: container.vault,
      search: container.search,
      decisions: container.decisions,
    },
    { sessionId, commit: input.autoCommit },
  );
  if (!approved.ok) return approved;
  return ok({
    decisionId: approved.value.decision.id,
    patchId,
    commit: approved.value.commit,
  });
}

function describeOutcome(outcome: ApproveOutcome): McpToolResult {
  const { commit, decisionId, patchId } = outcome;
  const committed = commit.status === KnowledgeState.enum.committed;
  const body = {
    approved: true,
    committed,
    decisionId,
    patchId,
    ...(commit.status === KnowledgeState.enum.committed
      ? {
          commitSha: commit.commitSha,
          ...(commit.indexWarning !== undefined
            ? { indexWarning: commit.indexWarning }
            : {}),
        }
      : {}),
    ...(commit.status === "failed" ? { warning: commit.error.message } : {}),
  };
  if (commit.status === KnowledgeState.enum.committed && commit.indexWarning) {
    logger.warn(
      { warning: commit.indexWarning },
      "commit succeeded with index warning",
    );
  }
  if (commit.status === "failed") {
    logger.warn(
      { warning: commit.error.message },
      "approved but commit failed (partial)",
    );
  }
  return jsonResult(body);
}

export async function handleApprove({ container, name, rawArgs }: ToolCall) {
  const input = ApprovePatchInput.parse(rawArgs);
  const id = PatchId.safeParse(input.patchId);
  if (!id.success) return invalidPatchId(input.patchId);
  // An MCP client is an agent, so its approval cannot stand in for the human
  // review that approvalMode "human" promises.
  if (container.config.approvalMode === "human") {
    return errorContent(
      appError(
        ErrorCode.enum.POLICY_CAPABILITY_DENIED,
        `approvalMode is "human", so an MCP client cannot approve patches. ` +
          `A person should run \`alex patch:approve ${id.data}\` or ` +
          `POST /patches/${id.data}/approve on the HTTP API ` +
          "(Authorization: Bearer $ALEX_API_TOKEN when a token is set). " +
          "Alternatively set approvalMode to auto-approve-librarian or auto-approve-all.",
      ),
    );
  }

  const r = await withSession(
    container.sessions,
    TRANSPORT,
    name,
    input,
    (sessionId) => approve(container, id.data, input, sessionId),
    async (value, sessionId) => {
      await container.sessions.appendEvent(sessionId, {
        kind: "patch-approved",
        patchId: value.patchId,
        approver: ApprovalActor.enum.agent,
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
  if (!r.ok) return errorContent(r.error);
  return describeOutcome(r.value);
}
