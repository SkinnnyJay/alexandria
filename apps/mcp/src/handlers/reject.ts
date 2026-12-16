import { rejectPatch } from "@alexandria/application";
import { ApprovalActor, PatchId } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import { errorContent, invalidPatchId, jsonResult } from "../results.js";
import { RejectPatchInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

export async function handleReject({ container, name, rawArgs }: ToolCall) {
  const input = RejectPatchInput.parse(rawArgs);
  const id = PatchId.safeParse(input.patchId);
  if (!id.success) return invalidPatchId(input.patchId);

  const r = await withSession(
    container.sessions,
    TRANSPORT,
    name,
    input,
    (sessionId) =>
      rejectPatch(
        id.data,
        ApprovalActor.enum.human,
        input.reason,
        {
          patches: container.patches,
          saveDecision: (d) => container.decisions.save(d),
        },
        { sessionId },
      ),
    async (_decision, sessionId) => {
      await container.sessions.appendEvent(sessionId, {
        kind: "patch-rejected",
        patchId: id.data,
        reason: input.reason,
      });
    },
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({ rejected: true, decisionId: r.value.id });
}
