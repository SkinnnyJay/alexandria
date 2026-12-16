/**
 * runLibrarian: run the maintenance pass on all vault pages.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import type { KnowledgePatch } from "@alexandria/contracts";
import { shouldAutoApprove } from "@alexandria/policy";
import type { ApprovalPolicy } from "@alexandria/policy";
import type {
  KnowledgeVaultPort,
  KnowledgeWriterPort,
  LibrarianPort,
  PatchStorePort,
  SearchPort,
  DecisionStorePort,
} from "../ports.js";
import { commitByPolicy } from "./auto-commit.js";
import { COMMIT_STATUS } from "./commit-status.js";
import { withBaseHash } from "./stamp-base.js";

export interface RunLibrarianPorts {
  vault: KnowledgeVaultPort;
  librarian: LibrarianPort;
  patches: PatchStorePort;
  approvalMode?: ApprovalPolicy;
  /** Required for the auto-approve path; unused under `human` approval. */
  writer?: KnowledgeWriterPort;
  search?: SearchPort;
  decisions?: DecisionStorePort;
}

export interface RunLibrarianOptions {
  maxCandidates?: number;
  dryRun?: boolean;
}

export interface RunLibrarianResult {
  candidatesFound: number;
  patchesGenerated: number;
  patchesSaved: number;
  patches: KnowledgePatch[];
  /**
   * Maintenance workflows that failed or produced an unusable page.
   *
   * Counted per workflow, not per candidate: workflows are chained, so one
   * page can have a workflow fail and still be improved by the next one.
   */
  skipped: number;
  /** Save errors (empty on dry-run or full success). */
  saveErrors: string[];
}

type PatchOutcome =
  | { saved: false; error: string }
  | { saved: true; patch?: KnowledgePatch; error?: string };

async function savePatch(
  patch: KnowledgePatch,
  ports: RunLibrarianPorts,
  policy: ApprovalPolicy,
): Promise<PatchOutcome> {
  const saved = await ports.patches.savePatch(patch);
  if (!saved.ok) {
    return { saved: false, error: `${patch.id}: ${saved.error.message}` };
  }

  const { writer, search, decisions, patches, vault } = ports;
  if (
    !shouldAutoApprove(patch.phase, policy) ||
    writer === undefined ||
    search === undefined
  ) {
    return { saved: true, patch: saved.value };
  }

  const committed = await commitByPolicy(saved.value, policy, {
    patches,
    writer,
    vault,
    search,
    decisions,
  });
  if (!committed.ok) {
    return { saved: true, error: `${patch.id}: ${committed.error.message}` };
  }
  const { commit } = committed.value;
  if (commit.status === COMMIT_STATUS.failed) {
    return {
      saved: true,
      error: `${patch.id}: approved but commit failed: ${commit.error.message}`,
    };
  }
  const reread = await patches.getPatch(saved.value.id);
  return { saved: true, patch: reread.ok ? reread.value : saved.value };
}

async function savePatches(
  patches: KnowledgePatch[],
  ports: RunLibrarianPorts,
) {
  const policy = ports.approvalMode ?? "human";
  // Stamp before committing anything, or a later patch records an earlier write as its base.
  const stamped: KnowledgePatch[] = [];
  for (const patch of patches) {
    stamped.push(await withBaseHash(patch, ports.vault));
  }

  let patchesSaved = 0;
  const savedPatches: KnowledgePatch[] = [];
  const saveErrors: string[] = [];
  for (const patch of stamped) {
    const outcome = await savePatch(patch, ports, policy);
    if (outcome.saved) patchesSaved++;
    if (outcome.error !== undefined) saveErrors.push(outcome.error);
    else if (outcome.saved && outcome.patch !== undefined) {
      savedPatches.push(outcome.patch);
    }
  }
  return { patchesSaved, patches: savedPatches, saveErrors };
}

export async function runLibrarian(
  ports: RunLibrarianPorts,
  options: RunLibrarianOptions = {},
): Promise<Result<RunLibrarianResult>> {
  const pagesResult = await ports.vault.listPages();
  if (!pagesResult.ok) return pagesResult;

  const runResult = await ports.librarian.runPass(pagesResult.value, options);
  if (!runResult.ok) return runResult;

  const { candidatesFound, patchesGenerated, patches, skipped } =
    runResult.value;
  const counts = { candidatesFound, patchesGenerated, skipped };

  if (options.dryRun) {
    return ok({ ...counts, patchesSaved: 0, patches, saveErrors: [] });
  }

  // Partial failure is reported: some patches may already be in Git.
  return ok({ ...counts, ...(await savePatches(patches, ports)) });
}
