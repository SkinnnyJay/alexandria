/**
 * CompilerPort: the interface for turning SourceRevisions into KnowledgePatches.
 *
 * @packageDocumentation
 */
import type {
  SourceRevision,
  Evidence,
  Claim,
  KnowledgePatch,
  KnowledgePage,
} from "@alexandria/contracts";
import type { SourceId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";

/**
 * Page facts the compiler cannot derive from claims alone.
 *
 * These have to reach the compiler rather than be patched onto the returned
 * record, because the compiler serializes the page's frontmatter — anything
 * applied afterwards would be missing from the bytes that get committed.
 *
 * Structurally identical to `PatchHints` in `@alexandria/application`; the two
 * stay in sync because Ring 2 must not depend on Ring 1.
 */
export interface PatchHints {
  /** Human-readable page title; falls back to a generated one when absent. */
  title?: string;
  /** Sources this page is synthesized from, written into `sourceIds`. */
  sourceIds?: SourceId[];
  /**
   * The ingested text this page is compiled from.
   *
   * Claims carry only one sentence per chunk, so a page built from claims
   * alone drops most of the document — it commits cleanly and then cannot be
   * found by search. The page body is the knowledge artifact; this is what
   * goes in it.
   */
  sourceText?: string;
}

export interface CompilerPort {
  extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>>;
  extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>>;
  generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
    hints?: PatchHints,
  ): Promise<Result<KnowledgePatch>>;
}
