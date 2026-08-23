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

/**
 * The page a patch proposes, or null when it cannot be parsed back.
 *
 * Lets one workflow's output become the next one's input, so a page needing
 * several fixes gets a single cumulative patch instead of a pile of rivals.
 */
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
   * ClaimStore for vault-claim sync + contradiction detect (Sprint E3).
   * When set, contradiction detection runs on ClaimStore claims (not raw page scan).
   */
  claimStore?: ClaimStoreLike;
}

export interface LibrarianRunResult {
  candidatesFound: number;
  patchesGenerated: number;
  patches: KnowledgePatch[];
  skipped: number;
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
    // Workflows are chained through the page, not run against the same base.
    // A patch is a whole-file replacement, so emitting one per workflow would
    // produce rivals for a single page where only the first can ever apply —
    // and, before optimistic concurrency, the later ones silently reverted it.
    let page = candidate.page;
    let latest: KnowledgePatch | null = null;
    const rationales: string[] = [];

    for (const workflow of allWorkflows) {
      const handles = candidate.reasons.some((r) =>
        workflow.handles.includes(r),
      );
      if (!handles) continue;

      const result = await workflow.run({ ...candidate, page });
      if (!result.ok) {
        logger.warn(
          {
            workflow: workflow.name,
            page: page.vaultPath,
            error: result.error.message,
          },
          "workflow failed",
        );
        skipped++;
        continue;
      }
      if (result.value === null) continue;

      const next = pageFromPatch(result.value);
      if (next === null) {
        logger.warn(
          { workflow: workflow.name, page: page.vaultPath },
          "workflow produced an unparseable page; skipping it",
        );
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

    if (latest !== null) {
      // The last patch already contains every earlier change, because each
      // workflow started from the previous one's output.
      patches.push({ ...latest, rationale: rationales.join("; ") });
    }
  }

  // E3: prefer ClaimStore-backed detect when store is wired; else page-text fallback.
  let contradictionPatch = null;
  if (claimStore !== undefined) {
    const claims = extractVaultClaimsFromPages(pages);
    if (dryRun !== true) {
      const synced = await syncClaimsFromPages(pages, claimStore);
      if (!synced.ok) {
        logger.warn({ error: synced.error }, "ClaimStore sync failed");
      } else {
        logger.info({ upserted: synced.value.upserted }, "ClaimStore synced");
      }
    }
    const conflicts = detectConflictsFromClaims(claims);
    contradictionPatch = buildContradictionReviewPatchFromConflicts(
      conflicts,
      pages,
    );
  } else {
    contradictionPatch = buildContradictionReviewPatch(pages);
  }

  if (contradictionPatch) {
    patches.push(contradictionPatch);
    logger.debug(
      { path: contradictionPatch.targetPath },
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
