/**
 * Typed ID schemas with prefix + ULID structure.
 * All IDs are strings at runtime; TypeScript aliases document their purpose.
 *
 * Format: `<prefix>_<ULID>` — e.g. `src_01JXXXXXXXXXXXXXXXXXXXXXXXXXX`
 * ULID is time-sortable Crockford base32 (26 chars).
 *
 * @packageDocumentation
 */
import { monotonicFactory } from "ulidx";
import { z } from "zod";

const ULID_PATTERN = "[0-9A-HJKMNP-TV-Z]{26}";
const ulid = monotonicFactory();

function idSchema(prefix: string) {
  return z
    .string()
    .regex(
      new RegExp(`^${prefix}_${ULID_PATTERN}$`),
      `Must be a valid ${prefix}_ prefixed ULID`,
    );
}

function newId(prefix: string): string {
  return `${prefix}_${ulid()}`;
}

// ── Entity IDs ─────────────────────────────────────────────────────────────────

export const VaultId = idSchema("vault");
export type VaultId = z.infer<typeof VaultId>;
export const newVaultId = (): VaultId => newId("vault") as VaultId;

export const SourceId = idSchema("src");
export type SourceId = z.infer<typeof SourceId>;
export const newSourceId = (): SourceId => newId("src") as SourceId;

export const SourceRevisionId = idSchema("rev");
export type SourceRevisionId = z.infer<typeof SourceRevisionId>;
export const newSourceRevisionId = (): SourceRevisionId =>
  newId("rev") as SourceRevisionId;

export const EvidenceId = idSchema("evd");
export type EvidenceId = z.infer<typeof EvidenceId>;
export const newEvidenceId = (): EvidenceId => newId("evd") as EvidenceId;

export const ClaimId = idSchema("clm");
export type ClaimId = z.infer<typeof ClaimId>;
export const newClaimId = (): ClaimId => newId("clm") as ClaimId;

export const PageId = idSchema("pg");
export type PageId = z.infer<typeof PageId>;
export const newPageId = (): PageId => newId("pg") as PageId;

export const PatchId = idSchema("kp");
export type PatchId = z.infer<typeof PatchId>;
export const newPatchId = (): PatchId => newId("kp") as PatchId;

export const WorkflowRunId = idSchema("wfr");
export type WorkflowRunId = z.infer<typeof WorkflowRunId>;
export const newWorkflowRunId = (): WorkflowRunId =>
  newId("wfr") as WorkflowRunId;

export const ResearchRunId = idSchema("rsr");
export type ResearchRunId = z.infer<typeof ResearchRunId>;
export const newResearchRunId = (): ResearchRunId =>
  newId("rsr") as ResearchRunId;

export const SessionId = idSchema("ses");
export type SessionId = z.infer<typeof SessionId>;
export const newSessionId = (): SessionId => newId("ses") as SessionId;

export const DecisionId = idSchema("dec");
export type DecisionId = z.infer<typeof DecisionId>;
export const newDecisionId = (): DecisionId => newId("dec") as DecisionId;

export const EvalResultId = idSchema("evl");
export type EvalResultId = z.infer<typeof EvalResultId>;
export const newEvalResultId = (): EvalResultId => newId("evl") as EvalResultId;
