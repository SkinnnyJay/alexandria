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
import type { CompilerPort } from "./types.js";

const WORDS_PER_CHUNK = 500;

function splitIntoChunks(text: string): Array<{ excerpt: string; start: number; end: number }> {
  const words = text.split(/\s+/);
  const chunks: Array<{ excerpt: string; start: number; end: number }> = [];

  let charOffset = 0;
  for (let i = 0; i < words.length; i += WORDS_PER_CHUNK) {
    const slice = words.slice(i, i + WORDS_PER_CHUNK);
    const excerpt = slice.join(" ");
    const start = charOffset;
    const end = start + Buffer.byteLength(excerpt, "utf8");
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

    const claims: Claim[] = evidence.map((evd) => ({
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
  ): Promise<Result<KnowledgePatch>> {
    const now = new Date().toISOString();
    const patchId = newPatchId();
    const pageId = existingPage?.id ?? newPageId();

    const title = existingPage?.title ?? "Synthesized Knowledge Page";
    const targetPath = existingPage?.vaultPath ?? `pages/${patchId}.md`;
    const claimIds = claims.map((c) => c.id);

    const body = [
      `# ${title}`,
      "",
      "## Claims",
      "",
      ...claims.map((c, i) => `${i + 1}. ${c.statement}`),
    ].join("\n");

    const page: KnowledgePage = {
      id: pageId,
      schemaVersion: 1,
      kind: existingPage?.kind ?? "synthesis",
      status: existingPage?.status ?? "draft",
      title,
      tags: existingPage?.tags ?? [],
      sourceIds: existingPage?.sourceIds ?? [],
      claimIds,
      createdAt: existingPage?.createdAt ?? now,
      updatedAt: now,
      vaultPath: targetPath,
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
      diff: "",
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
