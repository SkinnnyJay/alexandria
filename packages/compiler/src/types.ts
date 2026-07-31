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
import type { Result } from "@alexandria/errors";

export interface CompilerPort {
  extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>>;
  extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>>;
  generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
  ): Promise<Result<KnowledgePatch>>;
}
