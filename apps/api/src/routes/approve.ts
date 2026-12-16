import { approveAndCommit } from "@alexandria/application";
import type { ApproveAndCommitResult } from "@alexandria/application";
import { ApprovalActor, KnowledgeState } from "@alexandria/contracts";
import type { PatchId } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { Context } from "hono";
import {
  failure,
  HTTP_STATUS,
  invalidPatchId,
  patchIdParam,
  TRANSPORT,
} from "../http.js";
import type { RouteContext } from "../route-context.js";

function approve(container: AlexandriaContainer, id: PatchId) {
  return withSession(
    container.sessions,
    TRANSPORT,
    "POST /patches/approve",
    { patchId: id },
    async (sessionId) =>
      approveAndCommit(
        id,
        ApprovalActor.enum.human,
        "api approval",
        {
          patches: container.patches,
          writer: container.writer,
          vault: container.vault,
          search: container.search,
          decisions: container.decisions,
        },
        { sessionId, commit: true },
      ),
    async (value, sessionId) => {
      await container.sessions.appendEvent(sessionId, {
        kind: "patch-approved",
        patchId: id,
        approver: ApprovalActor.enum.human,
      });
      if (value.commit.status === KnowledgeState.enum.committed) {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-committed",
          patchId: id,
          commitSha: value.commit.commitSha,
        });
      }
    },
  );
}

function respond(c: Context, { commit, decision }: ApproveAndCommitResult) {
  const approved = { approved: true };
  if (commit.status === "failed") {
    return c.json(
      {
        ...approved,
        committed: false,
        decisionId: decision.id,
        warning: commit.error.message,
      },
      HTTP_STATUS.conflict,
    );
  }
  if (commit.status === "skipped") {
    return c.json({ ...approved, committed: false, decisionId: decision.id });
  }
  return c.json({
    ...approved,
    committed: true,
    decisionId: decision.id,
    commitSha: commit.commitSha,
    ...(commit.indexWarning !== undefined
      ? { indexWarning: commit.indexWarning }
      : {}),
  });
}

export function approvePatchHandler({ container }: RouteContext) {
  return async (c: Context) => {
    const id = patchIdParam(c.req.param("id"));
    if (id === undefined) return invalidPatchId(c);
    const result = await approve(container, id);
    if (!result.ok) return failure(c, result.error);
    return respond(c, result.value);
  };
}
