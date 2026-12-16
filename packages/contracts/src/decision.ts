/**
 * Decision: a human or policy approval/rejection of a staged patch.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { DecisionId, PatchId, SessionId } from "@alexandria/domain";
import { ApprovalOutcome } from "@alexandria/domain";

export const ApprovalActor = z.enum(["human", "policy"]);
export type ApprovalActor = z.infer<typeof ApprovalActor>;

export const DecisionSchema = z.object({
  id: DecisionId,
  schemaVersion: z.literal(1),
  patchId: PatchId,
  outcome: ApprovalOutcome,
  /** "human" = explicit user action; "policy" = automated rule */
  actor: ApprovalActor,
  reason: z.string().min(1),
  sessionId: SessionId.optional(),
  decidedAt: z.string().datetime(),
  /** Policy rule name that triggered this decision (if actor === 'policy') */
  policyRule: z.string().optional(),
});
export type Decision = z.infer<typeof DecisionSchema>;
