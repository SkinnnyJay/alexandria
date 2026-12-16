import { rejectPatch } from "@alexandria/application";
import { ApprovalActor } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { Context } from "hono";
import {
  failure,
  invalidPatchId,
  patchIdParam,
  readJson,
  TRANSPORT,
} from "../http.js";
import type { RouteContext } from "../route-context.js";

const DEFAULT_REASON = "api rejection";

export function rejectPatchHandler({ container }: RouteContext) {
  return async (c: Context) => {
    const id = patchIdParam(c.req.param("id"));
    if (id === undefined) return invalidPatchId(c);
    // The body is optional.
    const sent = await readJson<{ reason?: string }>(c);
    const body = sent === undefined ? {} : sent;
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "POST /patches/reject",
      { patchId: id, reason: body.reason },
      (sessionId) =>
        rejectPatch(
          id,
          ApprovalActor.enum.human,
          body.reason ?? DEFAULT_REASON,
          {
            patches: container.patches,
            saveDecision: (d) => container.decisions.save(d),
          },
          { sessionId },
        ),
      async (_value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-rejected",
          patchId: id,
          reason: body.reason ?? DEFAULT_REASON,
        });
      },
    );
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value);
  };
}
