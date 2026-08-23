/**
 * Librarian workflow definitions: named maintenance tasks that operate on pages.
 *
 * @packageDocumentation
 */
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { newPatchId, STUB_WORD_THRESHOLD } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { serializePage } from "@alexandria/vault";
import type { MaintenanceCandidate } from "./candidate-selector.js";

/** A maintenance workflow takes a candidate and optionally produces a patch */
export interface MaintenanceWorkflow {
  name: string;
  /** Which reasons this workflow handles */
  handles: string[];
  run(candidate: MaintenanceCandidate): Promise<Result<KnowledgePatch | null>>;
}

function inferTagsFromTitle(title: string): string[] {
  // Split on punctuation rather than deleting it, and keep Unicode letters.
  // Stripping them turned the title "Zürich Ålgård" into the tags "zrich" and
  // "lgrd" — persisted to Git, shown to the reader, and matched by no tag
  // filter anyone would type.
  return title
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length > 3)
    .slice(0, 5);
}

function buildUpdatePatch(
  page: KnowledgePage,
  body: string,
  rationale: string,
  overrides: Partial<KnowledgePage> = {},
): KnowledgePatch {
  const updated: KnowledgePage = {
    ...page,
    ...overrides,
    body,
    updatedAt: new Date().toISOString(),
    wordCount: body.trim().split(/\s+/).filter(Boolean).length,
  };

  return KnowledgePatchSchema.parse({
    id: newPatchId(),
    schemaVersion: 1,
    op: "update",
    state: "staged",
    phase: "librarian",
    targetPageId: page.id,
    targetPath: page.vaultPath,
    proposedContent: serializePage(updated),
    rationale,
    claimIds: page.claimIds,
    sourceIds: page.sourceIds,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
}

export const tagNormalizerWorkflow: MaintenanceWorkflow = {
  name: "tag-normalizer",
  handles: ["no-tags"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (page.tags.length > 0) return ok(null);

    const inferredTags = inferTagsFromTitle(page.title);
    if (inferredTags.length === 0) return ok(null);

    return ok(
      buildUpdatePatch(
        page,
        page.body,
        `Auto-tagged: inferred tags [${inferredTags.join(", ")}] from title`,
        { tags: inferredTags },
      ),
    );
  },
};

/**
 * Deterministic stub expansion: turn a short page into a structured outline
 * seeded from title, existing body, and tags — no LLM required.
 */
function expandStubBody(page: KnowledgePage): string {
  const existing = page.body.trim();
  const lead =
    existing.length > 0
      ? existing
      : `${page.title} is a knowledge page that needs further development.`;

  const tagLine =
    page.tags.length > 0
      ? page.tags.map((t) => `- Related: ${t}`).join("\n")
      : "- Related: _(add tags)_";

  const openQuestions = [
    `- What are the core claims about ${page.title}?`,
    "- Which primary sources support those claims?",
    "- How does this relate to neighboring concepts in the vault?",
  ].join("\n");

  return [
    lead,
    "",
    "## Overview",
    "",
    `**${page.title}** — expand this section with a concise definition and scope.`,
    "",
    "## Key points",
    "",
    `- Summary seed: ${lead.split(/[.!?]/)[0]?.trim() ?? page.title}`,
    "- Evidence: _(link sources)_",
    "- Status: draft stub pending curation",
    "",
    "## Open questions",
    "",
    openQuestions,
    "",
    "## See also",
    "",
    tagLine,
    "",
  ].join("\n");
}

export const stubExpanderWorkflow: MaintenanceWorkflow = {
  name: "stub-expander",
  handles: ["too-short"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (page.wordCount >= STUB_WORD_THRESHOLD) return ok(null);
    // Already expanded into the structured outline
    if (page.body.includes("## Open questions")) return ok(null);

    const stubBody = expandStubBody(page);
    return ok(
      buildUpdatePatch(
        page,
        stubBody,
        `Expanded stub (< ${STUB_WORD_THRESHOLD} words) into structured outline from title/tags`,
      ),
    );
  },
};

export const verifyPageWorkflow: MaintenanceWorkflow = {
  name: "librarian.verify-page",
  handles: ["no-sources", "no-claims", "stale"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    const issues: string[] = [];
    if (page.sourceIds.length === 0) issues.push("no sources");
    if (page.claimIds.length === 0) issues.push("no claims");
    if (candidate.reasons.includes("stale")) issues.push("stale");

    if (issues.length === 0) return ok(null);

    const notice = `\n\n> **Librarian verification:** Needs review (${issues.join(", ")}).`;
    if (page.body.includes("Librarian verification:")) return ok(null);

    return ok(
      buildUpdatePatch(
        page,
        `${page.body}${notice}`,
        `Verification flagged: ${issues.join(", ")}`,
      ),
    );
  },
};

export const mergeDuplicatesWorkflow: MaintenanceWorkflow = {
  name: "librarian.merge-duplicates",
  handles: ["duplicate-title"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes("duplicate-title")) return ok(null);
    if (page.body.includes("possible duplicate")) return ok(null);

    const notice =
      "\n\n> **Librarian note:** Possible duplicate title detected — consider merging.";
    return ok(
      buildUpdatePatch(
        page,
        `${page.body}${notice}`,
        "Flagged possible duplicate title for human merge review",
      ),
    );
  },
};

export const refreshSourceWorkflow: MaintenanceWorkflow = {
  name: "librarian.refresh-source",
  handles: ["stale"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes("stale")) return ok(null);
    if (page.body.includes("source refresh recommended")) return ok(null);

    const notice =
      "\n\n> **Librarian note:** Source refresh recommended — upstream may have changed.";
    return ok(
      buildUpdatePatch(
        page,
        `${page.body}${notice}`,
        "Marked page for upstream source refresh",
      ),
    );
  },
};

export const splitLongPageWorkflow: MaintenanceWorkflow = {
  name: "librarian.split-long-page",
  handles: ["too-long"],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes("too-long")) return ok(null);
    if (page.body.includes("consider splitting")) return ok(null);

    const notice =
      `\n\n> **Librarian note:** This page is ${page.wordCount} words — ` +
      "consider splitting it into focused pages.";
    return ok(
      buildUpdatePatch(
        page,
        `${page.body}${notice}`,
        `Flagged ${page.wordCount}-word page for human split review`,
      ),
    );
  },
};

export const builtinWorkflows: MaintenanceWorkflow[] = [
  tagNormalizerWorkflow,
  stubExpanderWorkflow,
  verifyPageWorkflow,
  mergeDuplicatesWorkflow,
  refreshSourceWorkflow,
  splitLongPageWorkflow,
];
