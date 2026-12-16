/**
 * Claim: a discrete, verifiable assertion extracted from evidence.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { ClaimId, EvidenceId, PageId } from "@alexandria/domain";
import { ClaimStatus } from "@alexandria/domain";

export const DEFAULT_CLAIM_CONFIDENCE = 0.5;

export const ClaimSchema = z.object({
  id: ClaimId,
  schemaVersion: z.literal(1),
  /** The claim as a declarative sentence */
  statement: z.string().min(1),
  status: ClaimStatus,
  /** IDs of evidence that support this claim */
  evidenceIds: z.array(EvidenceId).min(1),
  /** Optional: page this claim was committed to */
  pageId: PageId.optional(),
  /** LLM-assigned confidence 0-1 */
  confidence: z.number().min(0).max(1),
  /** Tags for categorization */
  tags: z.array(z.string()).default([]),
  extractedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Claim = z.infer<typeof ClaimSchema>;
