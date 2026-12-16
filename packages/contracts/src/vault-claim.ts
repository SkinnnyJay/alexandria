/**
 * VaultClaim: a page-linked assertion for contradiction detection.
 * Distinct from compiler Claim (which requires evidenceIds).
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { DEFAULT_CLAIM_CONFIDENCE } from "./claim.js";
import { ClaimId, PageId } from "@alexandria/domain";

export const VaultClaimSchema = z.object({
  id: ClaimId,
  schemaVersion: z.literal(1),
  pageId: PageId,
  vaultPath: z.string().min(1),
  statement: z.string().min(1),
  polarity: z.enum(["asserted", "negated"]).default("asserted"),
  confidence: z.number().min(0).max(1).default(DEFAULT_CLAIM_CONFIDENCE),
  createdAt: z.string().datetime(),
});
export type VaultClaim = z.infer<typeof VaultClaimSchema>;
