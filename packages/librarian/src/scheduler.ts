/**
 * Librarian scheduler: runs maintenance workflows on selected candidates.
 *
 * @packageDocumentation
 */
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";
import { parseFrontmatter, buildPage } from "@alexandria/vault";
import { selectMaintenanceCandidates } from "./candidate-selector.js";
import type { CandidateSelectionOptions } from "./candidate-selector.js";
import {
  buildContradictionReviewPatch,
  buildContradictionReviewPatchFromConflicts,
} from "./contradiction.js";
import {
  syncClaimsFromPages,
  extractVaultClaimsFromPages,
  detectConflictsFromClaims,
} from "./claim-store-sync.js";
import type { ClaimStoreLike } from "./claim-store-sync.js";
import type { MaintenanceWorkflow } from "./workflows.js";
import { builtinWorkflows } from "./workflows.js";

const logger = createLogger("librarian");

function pageFromPatch(patch: KnowledgePatch): KnowledgePage | null {
  const parsed = parseFrontmatter(patch.proposedContent);
  if (!parsed.ok) return null;
  const page = buildPage(parsed.value.frontmatter, parsed.value.body);
  return page.ok ? page.value : null;
}

export interface LibrarianRunOptions extends CandidateSelectionOptions {
  /** Additional custom workflows (merged with builtins) */
  extraWorkflows?: MaintenanceWorkflow[];
  /** Dry run: generate candidates and patches but don't apply */
  dryRun?: boolean;
  /**
   * ClaimStore for vault-claim sync. When set, contradiction detection runs on stored
   * claims rather than a raw page scan.
   */
  claimStore?: ClaimStoreLike;
}

export interface LibrarianRunResult {
  candidatesFound: number;
  patchesGenerated: number;
  patches: KnowledgePatch[];
  skipped: number;
}

type Candidate = ReturnType<typeof selectMaintenanceCandidates>[number];

/** The page a workflow's patch would produce, or null (logged) if unusable. */
function nextPage(
  workflow: MaintenanceWorkflow,
  page: KnowledgePage,
  patch: KnowledgePatch,
): KnowledgePage | null {
  const next = pageFromPatch(patch);
  if (next === null) {
    logger.warn(
      { workflow: workflow.name, page: page.vaultPath },
      "workflow produced an unparseable page; skipping it",
    );
  }
  return next;
}

// Workflows chain through the page: rival whole-file patches would revert each other.
async function maintain(
  candidate: Candidate,
  workflows: MaintenanceWorkflow[],
): Promise<{ patch: KnowledgePatch | null; skipped: number }> {
  let page = candidate.page;
  let latest: KnowledgePatch | null = null;
  let skipped = 0;
  const rationales: string[] = [];

  for (const workflow of workflows) {
    if (!candidate.reasons.some((r) => workflow.handles.includes(r))) continue;

    const result = await workflow.run({ ...candidate, page });
    if (!result.ok) {
      const { message: error } = result.error;
      logger.warn(
        { workflow: workflow.name, page: page.vaultPath, error },
        "workflow failed",
      );
      skipped++;
      continue;
    }
    if (result.value === null) continue;

    const next = nextPage(workflow, page, result.value);
    if (next === null) {
      skipped++;
      continue;
    }
    page = next;
    latest = result.value;
    rationales.push(result.value.rationale);
    logger.debug(
      { workflow: workflow.name, page: page.vaultPath },
      "workflow applied",
    );
  }

  const patch =
    latest === null ? null : { ...latest, rationale: rationales.join("; ") };
  return { patch, skipped };
}

async function contradictionPatchFor(
  pages: KnowledgePage[],
  claimStore: ClaimStoreLike | undefined,
  dryRun: boolean | undefined,
): Promise<KnowledgePatch | null> {
  if (claimStore === undefined) return buildContradictionReviewPatch(pages);
  const claims = extractVaultClaimsFromPages(pages);
  if (dryRun !== true) {
    const synced = await syncClaimsFromPages(pages, claimStore);
    if (!synced.ok) {
      logger.warn({ error: synced.error }, "ClaimStore sync failed");
    } else {
      logger.info({ upserted: synced.value.upserted }, "ClaimStore synced");
    }
  }
  return buildContradictionReviewPatchFromConflicts(
    detectConflictsFromClaims(claims),
    pages,
  );
}

export async function runLibrarian(
  pages: KnowledgePage[],
  options: LibrarianRunOptions = {},
): Promise<Result<LibrarianRunResult>> {
  const {
    extraWorkflows = [],
    claimStore,
    dryRun,
    ...selectionOptions
  } = options;
  const allWorkflows = [...builtinWorkflows, ...extraWorkflows];

  const candidates = selectMaintenanceCandidates(pages, selectionOptions);
  logger.info(
    { candidatesFound: candidates.length },
    "librarian candidates selected",
  );

  const patches: KnowledgePatch[] = [];
  let skipped = 0;
  for (const candidate of candidates) {
    const maintained = await maintain(candidate, allWorkflows);
    skipped += maintained.skipped;
    if (maintained.patch !== null) patches.push(maintained.patch);
  }

  const review = await contradictionPatchFor(pages, claimStore, dryRun);
  if (review) {
    patches.push(review);
    logger.debug(
      { path: review.targetPath },
      "contradiction review patch generated",
    );
  }

  return ok({
    candidatesFound: candidates.length,
    patchesGenerated: patches.length,
    patches,
    skipped,
  });
}
