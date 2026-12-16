import { listPatches, reviewPatch } from "@alexandria/application";
import { KnowledgeState } from "@alexandria/contracts";
import { ErrorCode } from "@alexandria/errors";
import type { Context } from "hono";
import { failure, invalidPatchId, patchIdParam, refuse } from "../http.js";
import type { RouteContext } from "../route-context.js";

export function listPatchesHandler({ container }: RouteContext) {
  return async (c: Context) => {
    const stateParam = c.req.query("state") ?? KnowledgeState.enum.staged;
    const state = KnowledgeState.safeParse(stateParam);
    if (!state.success) {
      return refuse(
        c,
        ErrorCode.enum.PATCH_INVALID,
        `Invalid state ${stateParam}. Expected one of: ${KnowledgeState.options.join(", ")}`,
      );
    }
    const result = await listPatches(
      { patches: container.patches },
      state.data,
    );
    if (!result.ok) return failure(c, result.error);
    return c.json({ patches: result.value });
  };
}

export function showPatchHandler({ container }: RouteContext) {
  return async (c: Context) => {
    const id = patchIdParam(c.req.param("id"));
    if (id === undefined) return invalidPatchId(c);
    // Diff is computed against the vault's current bytes; a stored diff would go stale.
    const result = await reviewPatch(id, {
      patches: container.patches,
      vault: container.vault,
    });
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value);
  };
}
