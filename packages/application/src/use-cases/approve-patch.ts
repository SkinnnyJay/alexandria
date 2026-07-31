/**
 * approvePatch / rejectPatch: human or policy decision on a staged patch.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type { Decision } from "@alexandria/contracts";
import { DecisionSchema } from "@alexandria/contracts";
import type { PatchId, SessionId } from "@alexandria/domain";
import { newDecisionId } from "@alexandria/domain";
import type { PatchStorePort } from "../ports.js";

export interface ApprovalPorts {
  patches: PatchStorePort;
  /** Optional persistence for audit trail */
  saveDecision?: (decision: Decision) => Promise<Result<Decision>>;
}

export interface ApprovalOptions {
  /** Link decision to an agent/session audit trail */
  sessionId?: SessionId;
}

export async function approvePatch(
  id: PatchId,
  actor: "human" | "policy",
  reason: string,
  ports: ApprovalPorts,
  options: ApprovalOptions = {},
): Promise<Result<Decision>> {
  const patchResult = await ports.patches.getPatch(id);
  if (!patchResult.ok) return patchResult;

  const patch = patchResult.value;

  if (patch.state === "committed" || patch.state === "rejected") {
    return err(
      appError(
        "PATCH_INVALID",
        `Patch ${id} is already in terminal state '${patch.state}'`,
      ),
    );
  }

  const updated = await ports.patches.updatePatchState(id, "approved");
  if (!updated.ok) return updated;

  const decision = DecisionSchema.parse({
    id: newDecisionId(),
    schemaVersion: 1,
    patchId: id,
    outcome: "approved",
    actor,
    reason,
    decidedAt: new Date().toISOString(),
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
  });

  if (ports.saveDecision) {
    const saved = await ports.saveDecision(decision);
    if (!saved.ok) return saved;
  }

  return ok(decision);
}

export async function rejectPatch(
  id: PatchId,
  actor: "human" | "policy",
  reason: string,
  ports: ApprovalPorts,
  options: ApprovalOptions = {},
): Promise<Result<Decision>> {
  const patchResult = await ports.patches.getPatch(id);
  if (!patchResult.ok) return patchResult;

  const updated = await ports.patches.updatePatchState(id, "rejected", {
    rejectionReason: reason,
  });
  if (!updated.ok) return updated;

  const decision = DecisionSchema.parse({
    id: newDecisionId(),
    schemaVersion: 1,
    patchId: id,
    outcome: "rejected",
    actor,
    reason,
    decidedAt: new Date().toISOString(),
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
  });

  if (ports.saveDecision) {
    const saved = await ports.saveDecision(decision);
    if (!saved.ok) return saved;
  }

  return ok(decision);
}
