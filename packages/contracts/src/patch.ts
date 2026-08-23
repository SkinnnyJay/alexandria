/**
 * KnowledgePatch: a proposed change to a vault page (or new page creation).
 * Patches flow through the validation → approval → commit pipeline.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import {
  PatchId,
  PageId,
  WorkflowRunId,
  SourceId,
  ClaimId,
  VaultPath,
  KnowledgeState,
  GitLifecyclePhase,
} from "@alexandria/domain";

export const PatchOp = z.enum([
  "create", // new page
  "update", // modify existing page
  "delete", // archive a page
  "rename", // rename/move a page
]);
export type PatchOp = z.infer<typeof PatchOp>;

export const KnowledgePatchSchema = z.object({
  id: PatchId,
  schemaVersion: z.literal(1),
  op: PatchOp,
  state: KnowledgeState,
  phase: GitLifecyclePhase,
  /** Optional page this patch modifies */
  targetPageId: PageId.optional(),
  /** Proposed vault-relative path (must satisfy VaultPath — no '..', not absolute) */
  targetPath: VaultPath,
  /** Full proposed Markdown content (frontmatter + body) */
  proposedContent: z.string(),
  /**
   * SHA-256 of the target file as it stood when this patch was built.
   *
   * Checked at commit time: two patches derived from the same base would
   * otherwise both apply, and the second — a whole-file replacement — would
   * silently revert the first. Absent for a create, or for a patch built
   * without access to the vault.
   */
  baseContentHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** Reason this patch was generated */
  rationale: z.string().min(1),
  /** Sources cited in this patch */
  sourceIds: z.array(SourceId).default([]),
  /** Claims included in this patch */
  claimIds: z.array(ClaimId).default([]),
  /** Run that produced this patch */
  workflowRunId: WorkflowRunId.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** Git commit SHA once committed */
  commitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  /** Rejection reason if state === 'rejected' */
  rejectionReason: z.string().optional(),
});
export type KnowledgePatch = z.infer<typeof KnowledgePatchSchema>;

/**
 * A patch cleared for writing to Git.
 *
 * Differs from `KnowledgePatch` only in its state: the writer must never be
 * handed something still awaiting review. There is no staging directory — the
 * proposed content goes straight to the vault under the vault lock — so this
 * carries no staging path, hash, or timestamp to fabricate.
 */
export const StagedPatchSchema = KnowledgePatchSchema.extend({
  state: z.literal("approved"),
});
export type StagedPatch = z.infer<typeof StagedPatchSchema>;
