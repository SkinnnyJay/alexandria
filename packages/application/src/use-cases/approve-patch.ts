/**
 * approvePatch / rejectPatch: human, policy or agent decision on a staged patch.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import type {
  ApprovalActor,
  Decision,
  KnowledgePatch,
} from "@alexandria/contracts";
import { DecisionSchema } from "@alexandria/contracts";
import type { PatchId, SessionId } from "@alexandria/domain";
import {
  ApprovalOutcome,
  KnowledgeState,
  newDecisionId,
} from "@alexandria/domain";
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

// Validate the reason before mutating the patch state.
function requireReason(reason: string): Result<string> {
  const trimmed = reason.trim();
  if (trimmed.length === 0) {
    return err(
      appError(
        ErrorCode.enum.VALIDATION_FAILED,
        "A decision reason must not be empty",
      ),
    );
  }
  return ok(trimmed);
}

async function loadOpenPatch(
  id: PatchId,
  patches: PatchStorePort,
): Promise<Result<KnowledgePatch>> {
  const patch = await patches.getPatch(id);
  if (!patch.ok) return patch;
  const { state } = patch.value;
  if (
    state === KnowledgeState.enum.committed ||
    state === KnowledgeState.enum.rejected
  ) {
    return err(
      appError(
        ErrorCode.enum.PATCH_INVALID,
        `Patch ${id} is already in terminal state '${state}'`,
      ),
    );
  }
  return patch;
}

export async function approvePatch(
  id: PatchId,
  actor: ApprovalActor,
  reason: string,
  ports: ApprovalPorts,
  options: ApprovalOptions = {},
): Promise<Result<Decision>> {
  const checkedReason = requireReason(reason);
  if (!checkedReason.ok) return checkedReason;

  const patch = await loadOpenPatch(id, ports.patches);
  if (!patch.ok) return patch;

  const updated = await ports.patches.updatePatchState(
    id,
    KnowledgeState.enum.approved,
  );
  if (!updated.ok) return updated;

  const decision = DecisionSchema.parse({
    id: newDecisionId(),
    schemaVersion: 1,
    patchId: id,
    outcome: ApprovalOutcome.enum.approved,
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
  actor: ApprovalActor,
  reason: string,
  ports: ApprovalPorts,
  options: ApprovalOptions = {},
): Promise<Result<Decision>> {
  const checkedReason = requireReason(reason);
  if (!checkedReason.ok) return checkedReason;

  const patch = await loadOpenPatch(id, ports.patches);
  if (!patch.ok) return patch;

  const updated = await ports.patches.updatePatchState(
    id,
    KnowledgeState.enum.rejected,
    {
      rejectionReason: checkedReason.value,
    },
  );
  if (!updated.ok) return updated;

  const decision = DecisionSchema.parse({
    id: newDecisionId(),
    schemaVersion: 1,
    patchId: id,
    outcome: ApprovalOutcome.enum.rejected,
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
