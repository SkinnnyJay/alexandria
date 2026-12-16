/**
 * Offline (deterministic) compiler implementation — no LLM required.
 * Splits text into chunks, extracts trivial claims, and generates a staged patch.
 *
 * @packageDocumentation
 */
import {
  newEvidenceId,
  newClaimId,
  newPatchId,
  newPageId,
  MAX_PAGE_SOURCE_CHARS,
  MAX_CLAIMS_PER_PAGE,
  ClaimStatus,
  GitLifecyclePhase,
  KnowledgeState,
  PageKind,
  PageStatus,
} from "@alexandria/domain";
import { PatchOp } from "@alexandria/contracts";
import type {
  SourceRevision,
  Evidence,
  Claim,
  KnowledgePatch,
  KnowledgePage,
} from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { serializePage } from "@alexandria/vault";
import type { CompilerPort, PatchHints } from "./types.js";

const WORDS_PER_CHUNK = 500;
/** Length of a claim taken from text with no sentence punctuation. */
const UNPUNCTUATED_CLAIM_CHARS = 200;
const OFFLINE_CLAIM_CONFIDENCE = 0.8;
const DEFAULT_SYNTHESIZED_TITLE = "Synthesized Knowledge Page";

function truncateSource(text: string | undefined): string | undefined {
  const trimmed = text?.trim();
  if (trimmed === undefined || trimmed.length === 0) return undefined;
  if (trimmed.length <= MAX_PAGE_SOURCE_CHARS) return trimmed;
  return (
    `${trimmed.slice(0, MAX_PAGE_SOURCE_CHARS)}\n\n` +
    `> _Source truncated at ${MAX_PAGE_SOURCE_CHARS.toLocaleString("en-US")} ` +
    `characters of ${trimmed.length.toLocaleString("en-US")}; ` +
    `the full text is kept with the source revision._`
  );
}

function splitIntoChunks(
  text: string,
): Array<{ excerpt: string; start: number; end: number }> {
  const words = text.split(/\s+/);
  const chunks: Array<{ excerpt: string; start: number; end: number }> = [];

  let charOffset = 0;
  for (let i = 0; i < words.length; i += WORDS_PER_CHUNK) {
    const slice = words.slice(i, i + WORDS_PER_CHUNK);
    const excerpt = slice.join(" ");
    const start = charOffset;
    const end = start + Buffer.byteLength(excerpt, "utf-8");
    chunks.push({ excerpt, start, end });
    charOffset = end + 1;
  }

  return chunks;
}

function firstSentence(text: string): string {
  const match = /[^.!?]+[.!?]/.exec(text);
  if (match) return match[0].trim();
  return text.slice(0, UNPUNCTUATED_CLAIM_CHARS).trim();
}

function synthesizePage(
  claims: Claim[],
  existingPage: KnowledgePage | undefined,
  hints: PatchHints | undefined,
  defaults: { pageId: KnowledgePage["id"]; targetPath: string; now: string },
): KnowledgePage {
  const { pageId, targetPath, now } = defaults;
  const title =
    existingPage?.title ?? hints?.title ?? DEFAULT_SYNTHESIZED_TITLE;
  const claimList = claims.map((c, i) => `${i + 1}. ${c.statement}`);
  const source = truncateSource(hints?.sourceText);
  const body = [
    `# ${title}`,
    "",
    ...(source !== undefined && source.length > 0 ? [source, ""] : []),
    "## Claims",
    "",
    ...claimList,
  ].join("\n");

  return {
    id: pageId,
    schemaVersion: 1,
    kind: existingPage?.kind ?? PageKind.enum.synthesis,
    status: existingPage?.status ?? PageStatus.enum.draft,
    title,
    tags: existingPage?.tags ?? [],
    sourceIds: hints?.sourceIds ?? existingPage?.sourceIds ?? [],
    claimIds: claims.map((c) => c.id),
    createdAt: existingPage?.createdAt ?? now,
    updatedAt: now,
    vaultPath: targetPath,
    ...(existingPage?.extraFrontmatter !== undefined
      ? { extraFrontmatter: existingPage.extraFrontmatter }
      : {}),
    body,
    wordCount: body.trim().split(/\s+/).filter(Boolean).length,
  };
}

export class OfflineCompiler implements CompilerPort {
  async extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>> {
    const now = new Date().toISOString();
    const chunks = splitIntoChunks(revision.rawText);

    const evidence: Evidence[] = chunks.map(({ excerpt, start, end }) => ({
      id: newEvidenceId(),
      schemaVersion: 1 as const,
      sourceId: revision.sourceId,
      revisionId: revision.id,
      excerpt,
      offsetStart: start,
      offsetEnd: end,
      extractedAt: now,
    }));

    return ok(evidence);
  }

  async extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>> {
    const now = new Date().toISOString();

    const claims: Claim[] = evidence
      .slice(0, MAX_CLAIMS_PER_PAGE)
      .map((evd) => ({
        id: newClaimId(),
        schemaVersion: 1 as const,
        statement: firstSentence(evd.excerpt),
        status: ClaimStatus.enum.supported,
        evidenceIds: [evd.id],
        confidence: OFFLINE_CLAIM_CONFIDENCE,
        tags: [],
        extractedAt: now,
        updatedAt: now,
      }));

    return ok(claims);
  }

  async generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
    hints?: PatchHints,
  ): Promise<Result<KnowledgePatch>> {
    const now = new Date().toISOString();
    const patchId = newPatchId();
    const targetPath = existingPage?.vaultPath ?? `pages/${patchId}.md`;
    const page = synthesizePage(claims, existingPage, hints, {
      pageId: existingPage?.id ?? newPageId(),
      targetPath,
      now,
    });

    const patch: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1 as const,
      op: existingPage ? PatchOp.enum.update : PatchOp.enum.create,
      state: KnowledgeState.enum.staged,
      phase: GitLifecyclePhase.enum.compile,
      targetPath,
      proposedContent: serializePage(page),
      rationale: "Offline compiler synthesized patch from extracted claims",
      sourceIds: page.sourceIds,
      claimIds: page.claimIds,
      createdAt: now,
      updatedAt: now,
      ...(existingPage ? { targetPageId: existingPage.id } : {}),
    };

    return ok(patch);
  }
}
