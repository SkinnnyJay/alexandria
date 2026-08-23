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
  /**
   * The rule that produced a policy approval, recorded on the Decision.
   * "approved by policy" is not auditable on its own — *which* policy matters.
   */
  policyRule?: string;
}

/**
 * A decision needs a reason before anything is mutated.
 *
 * `DecisionSchema` requires a non-empty reason and `.parse` throws — but the
 * patch's state is changed first, so an empty reason used to leave the patch
 * terminal with no Decision row and an unstructured 500 at the transport.
 */
function requireReason(reason: string): Result<string> {
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    return err(
      appError("VALIDATION_FAILED", "A decision reason must not be empty"),
    );
  }
  return ok(trimmed);
}

export async function approvePatch(
  id: PatchId,
  actor: "human" | "policy",
  reason: string,
  ports: ApprovalPorts,
  options: ApprovalOptions = {},
): Promise<Result<Decision>> {
  const checkedReason = requireReason(reason);
  if (!checkedReason.ok) return checkedReason;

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
    reason: checkedReason.value,
    decidedAt: new Date().toISOString(),
    ...(options.sessionId !== undefined
      ? { sessionId: options.sessionId }
      : {}),
    ...(options.policyRule !== undefined
      ? { policyRule: options.policyRule }
      : {}),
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
  const checkedReason = requireReason(reason);
  if (!checkedReason.ok) return checkedReason;

  const patchResult = await ports.patches.getPatch(id);
  if (!patchResult.ok) return patchResult;

  if (
    patchResult.value.state === "committed" ||
    patchResult.value.state === "rejected"
  ) {
    return err(
      appError(
        "PATCH_INVALID",
        `Patch ${id} is already in terminal state '${patchResult.value.state}'`,
      ),
    );
  }

  const updated = await ports.patches.updatePatchState(id, "rejected", {
    rejectionReason: checkedReason.value,
  });
  if (!updated.ok) return updated;

  const decision = DecisionSchema.parse({
    id: newDecisionId(),
    schemaVersion: 1,
    patchId: id,
    outcome: "rejected",
    actor,
    reason: checkedReason.value,
    decidedAt: new Date().toISOString(),
    ...(options.sessionId !== undefined
      ? { sessionId: options.sessionId }
      : {}),
  });

  if (ports.saveDecision) {
    const saved = await ports.saveDecision(decision);
    if (!saved.ok) return saved;
  }

  return ok(decision);
}
