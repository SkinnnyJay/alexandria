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
} from "@alexandria/domain";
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
/** Last-resort page title when neither an existing page nor the caller supplies one. */
const DEFAULT_SYNTHESIZED_TITLE = "Synthesized Knowledge Page";

/**
 * Source text bounded for embedding in a page, with a visible marker when it
 * was cut. Truncating silently would make the page look complete when the
 * document it came from is not — the full text is still in the source
 * revision, which is what provenance is for.
 */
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
    charOffset = end + 1; // +1 for the space separator
  }

  return chunks;
}

function firstSentence(text: string): string {
  const match = /[^.!?]+[.!?]/.exec(text);
  if (match) return match[0].trim();
  return text.slice(0, 200).trim();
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

    // Bounded: the claim list is a digest of the document, and one entry per
    // 500-word chunk stops being that well before a large import is done.
    const claims: Claim[] = evidence
      .slice(0, MAX_CLAIMS_PER_PAGE)
      .map((evd) => ({
        id: newClaimId(),
        schemaVersion: 1 as const,
        statement: firstSentence(evd.excerpt),
        status: "supported" as const,
        evidenceIds: [evd.id],
        confidence: 0.8,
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
    const pageId = existingPage?.id ?? newPageId();

    const title =
      existingPage?.title ?? hints?.title ?? DEFAULT_SYNTHESIZED_TITLE;
    const targetPath = existingPage?.vaultPath ?? `pages/${patchId}.md`;
    const claimIds = claims.map((c) => c.id);

    const claimList = claims.map((c, i) => `${i + 1}. ${c.statement}`);
    const source = truncateSource(hints?.sourceText);
    const body = [
      `# ${title}`,
      "",
      // The document first, then what was extracted from it. A claims-only
      // page loses everything after each chunk's first sentence.
      ...(source !== undefined && source.length > 0 ? [source, ""] : []),
      "## Claims",
      "",
      ...claimList,
    ].join("\n");

    const page: KnowledgePage = {
      id: pageId,
      schemaVersion: 1,
      kind: existingPage?.kind ?? "synthesis",
      status: existingPage?.status ?? "draft",
      title,
      tags: existingPage?.tags ?? [],
      sourceIds: hints?.sourceIds ?? existingPage?.sourceIds ?? [],
      claimIds,
      createdAt: existingPage?.createdAt ?? now,
      updatedAt: now,
      vaultPath: targetPath,
      // Frontmatter Alexandria does not own survives a recompile: the body is
      // derived from the source and is ours to rewrite, `author:` and friends
      // are not.
      ...(existingPage?.extraFrontmatter !== undefined
        ? { extraFrontmatter: existingPage.extraFrontmatter }
        : {}),
      body,
      wordCount: body.trim().split(/\s+/).filter(Boolean).length,
    };

    const proposedContent = serializePage(page);

    const patch: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1 as const,
      op: existingPage ? "update" : "create",
      state: "staged" as const,
      phase: "compile" as const,
      targetPath,
      proposedContent,
      rationale: "Offline compiler synthesized patch from extracted claims",
      sourceIds: page.sourceIds,
      claimIds,
      createdAt: now,
      updatedAt: now,
      ...(existingPage ? { targetPageId: existingPage.id } : {}),
    };

    return ok(patch);
  }
}
