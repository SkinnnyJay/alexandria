/**
 * Librarian workflow definitions: named maintenance tasks that operate on pages.
 *
 * @packageDocumentation
 */
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema, PatchOp } from "@alexandria/contracts";
import {
  GitLifecyclePhase,
  KnowledgeState,
  newPatchId,
  STUB_WORD_THRESHOLD,
} from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { serializePage } from "@alexandria/vault";
import type { MaintenanceCandidate } from "./candidate-selector.js";
import { REASON } from "./reasons.js";
import { expandStubBody } from "./stub-body.js";

/** A maintenance workflow takes a candidate and optionally produces a patch */
export interface MaintenanceWorkflow {
  name: string;
  /** Which reasons this workflow handles */
  handles: string[];
  run(candidate: MaintenanceCandidate): Promise<Result<KnowledgePatch | null>>;
}

const MAX_SHORT_WORD_LEN = 3;
const MAX_INFERRED_TAGS = 5;

function inferTagsFromTitle(title: string): string[] {
  // Keep Unicode letters and split (not delete) on punctuation.
  return title
    .toLowerCase()
    .split(/[^\p{L}\p{N}-]+/u)
    .filter((w) => w.length > MAX_SHORT_WORD_LEN)
    .slice(0, MAX_INFERRED_TAGS);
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
    op: PatchOp.enum.update,
    state: KnowledgeState.enum.staged,
    phase: GitLifecyclePhase.enum.librarian,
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
  handles: [REASON.noTags],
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

export const stubExpanderWorkflow: MaintenanceWorkflow = {
  name: "stub-expander",
  handles: [REASON.tooShort],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (page.wordCount >= STUB_WORD_THRESHOLD) return ok(null);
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
  handles: [REASON.noSources, REASON.noClaims, REASON.stale],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    const issues: string[] = [];
    if (page.sourceIds.length === 0) issues.push("no sources");
    if (page.claimIds.length === 0) issues.push("no claims");
    if (candidate.reasons.includes(REASON.stale)) issues.push(REASON.stale);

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
  handles: [REASON.duplicateTitle],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes(REASON.duplicateTitle)) return ok(null);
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
  handles: [REASON.stale],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes(REASON.stale)) return ok(null);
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
  handles: [REASON.tooLong],
  async run(candidate): Promise<Result<KnowledgePatch | null>> {
    const page = candidate.page;
    if (!candidate.reasons.includes(REASON.tooLong)) return ok(null);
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
