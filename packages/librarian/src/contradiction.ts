/**
 * Vault-level contradiction detection: find opposing claim-like sentences
 * across pages and stage a synthesis review page.
 *
 * @packageDocumentation
 */
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { PageStatus } from "@alexandria/domain";
import { detectMeasurementConflicts } from "./contradiction/measurement.js";
import { detectNegationConflicts } from "./contradiction/negation.js";
import { pairKey } from "./contradiction/pairs.js";
import { buildContradictionReviewPatchFromConflicts } from "./contradiction/review-patch.js";
import type { ConflictPair } from "./contradiction/types.js";
import { CONTRADICTION_REVIEW_PATH } from "./contradiction/types.js";

export { buildContradictionReviewPatchFromConflicts } from "./contradiction/review-patch.js";
export { extractClaimSentences } from "./contradiction/text.js";
export {
  type ClaimSentence,
  CONTRADICTION_REVIEW_PATH,
  type ConflictPair,
} from "./contradiction/types.js";

const MAX_CONFLICTS_IN_REVIEW = 50;

// Negations rank first so noisier numeric findings cannot push them off the capped page.
function compareConflicts(x: ConflictPair, y: ConflictPair): number {
  const rank = (c: ConflictPair) => (c.kind === "negation" ? 0 : 1);
  if (rank(x) !== rank(y)) return rank(x) - rank(y);
  const kx = pairKey(x.a, x.b);
  const ky = pairKey(y.a, y.b);
  if (kx === ky) return 0;
  return kx < ky ? -1 : 1;
}

/**
 * Detect cross-page conflicting sentence pairs.
 * Returns a stably sorted, capped list for deterministic review pages.
 */
export function detectConflictPairs(pages: KnowledgePage[]): ConflictPair[] {
  const eligible = pages.filter(
    (p) =>
      p.status !== PageStatus.enum.archived &&
      p.vaultPath !== CONTRADICTION_REVIEW_PATH,
  );
  return [
    ...detectNegationConflicts(eligible),
    ...detectMeasurementConflicts(eligible),
  ]
    .sort(compareConflicts)
    .slice(0, MAX_CONFLICTS_IN_REVIEW);
}

/**
 * Build a create/update patch for `reviews/contradictions.md`, or null if
 * no conflicts / already listed (idempotent). Uses page-text heuristics.
 * Prefer ClaimStore path via `buildContradictionReviewPatchFromConflicts`
 * when vault claims are available.
 */
export function buildContradictionReviewPatch(
  pages: KnowledgePage[],
): KnowledgePatch | null {
  return buildContradictionReviewPatchFromConflicts(
    detectConflictPairs(pages),
    pages,
  );
}
