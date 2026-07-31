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
  "create",      // new page
  "update",      // modify existing page
  "delete",      // archive a page
  "rename",      // rename/move a page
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
  /** Unified diff against current HEAD content (empty for creates) */
  diff: z.string().default(""),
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
  commitSha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  /** Rejection reason if state === 'rejected' */
  rejectionReason: z.string().optional(),
});
export type KnowledgePatch = z.infer<typeof KnowledgePatchSchema>;

/** A patch that has cleared validation and is ready for human or policy review */
export const StagedPatchSchema = KnowledgePatchSchema.extend({
  state: z.literal("validated"),
  /** Path to staged file in .tmp/staging/ */
  stagingPath: z.string().min(1),
  /** SHA-256 of proposedContent for integrity check */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  stagedAt: z.string().datetime(),
});
export type StagedPatch = z.infer<typeof StagedPatchSchema>;
