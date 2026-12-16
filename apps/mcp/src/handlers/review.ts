import { listPatches, reviewPatch } from "@alexandria/application";
import { PatchId } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import { errorContent, invalidPatchId, jsonResult } from "../results.js";
import { ReviewStatusInput, ShowPatchInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

export async function handleShowPatch({ container, name, rawArgs }: ToolCall) {
  const input = ShowPatchInput.parse(rawArgs);
  const id = PatchId.safeParse(input.patchId);
  if (!id.success) return invalidPatchId(input.patchId);

  const r = await withSession(
    container.sessions,
    TRANSPORT,
    name,
    rawArgs,
    () =>
      reviewPatch(id.data, {
        patches: container.patches,
        vault: container.vault,
      }),
  );
  if (!r.ok) return errorContent(r.error);

  const { patch: p, diff, targetExists } = r.value;
  return jsonResult({
    id: p.id,
    op: p.op,
    state: p.state,
    phase: p.phase,
    targetPath: p.targetPath,
    rationale: p.rationale,
    diff,
    targetExists,
    ...(p.commitSha !== undefined ? { commitSha: p.commitSha } : {}),
    ...(input.includeContent ? { proposedContent: p.proposedContent } : {}),
  });
}

export async function handleReviewStatus({
  container,
  name,
  rawArgs,
}: ToolCall) {
  const input = ReviewStatusInput.parse(rawArgs);
  const listed = await withSession(
    container.sessions,
    TRANSPORT,
    name,
    rawArgs,
    () => listPatches({ patches: container.patches }, input.state),
  );
  if (!listed.ok) return errorContent(listed.error);
  return jsonResult({
    state: input.state,
    count: listed.value.length,
    patches: listed.value.map((p) => ({
      id: p.id,
      path: p.targetPath,
      op: p.op,
      state: p.state,
    })),
  });
}
