import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema, PatchOp } from "@alexandria/contracts";
import {
  GitLifecyclePhase,
  KnowledgeState,
  newPageId,
  newPatchId,
  PageKind,
  PageStatus,
} from "@alexandria/domain";
import { serializePage } from "@alexandria/vault";
import { alreadyListed, buildReviewBody } from "./review-body.js";
import type { ConflictPair } from "./types.js";
import { CONTRADICTION_REVIEW_PATH } from "./types.js";

function reviewPage(
  body: string,
  existing: KnowledgePage | undefined,
  now: string,
): KnowledgePage {
  return {
    id: existing?.id ?? newPageId(),
    schemaVersion: 1,
    kind: PageKind.enum.synthesis,
    status: existing?.status ?? PageStatus.enum.draft,
    title: "Contradiction review",
    tags: ["librarian", "contradiction", "review"],
    sourceIds: existing?.sourceIds ?? [],
    claimIds: existing?.claimIds ?? [],
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    vaultPath: CONTRADICTION_REVIEW_PATH,
    body,
    wordCount: body.trim().split(/\s+/).filter(Boolean).length,
  };
}

/**
 * Build a create/update patch for `reviews/contradictions.md`, or null if
 * no conflicts / already listed (idempotent).
 */
export function buildContradictionReviewPatchFromConflicts(
  conflicts: ConflictPair[],
  pages: KnowledgePage[],
): KnowledgePatch | null {
  if (conflicts.length === 0) return null;

  const existing = pages.find((p) => p.vaultPath === CONTRADICTION_REVIEW_PATH);
  if (existing && alreadyListed(existing.body, conflicts)) {
    return null;
  }

  const now = new Date().toISOString();
  const page = reviewPage(buildReviewBody(conflicts), existing, now);
  const base = {
    id: newPatchId(),
    schemaVersion: 1 as const,
    state: KnowledgeState.enum.staged,
    phase: GitLifecyclePhase.enum.librarian,
    targetPath: CONTRADICTION_REVIEW_PATH,
    proposedContent: serializePage(page),
    rationale: `Detected ${conflicts.length} possible contradiction(s) across vault pages`,
    createdAt: now,
    updatedAt: now,
  };

  return KnowledgePatchSchema.parse(
    existing
      ? { ...base, op: PatchOp.enum.update, targetPageId: existing.id }
      : { ...base, op: PatchOp.enum.create },
  );
}
