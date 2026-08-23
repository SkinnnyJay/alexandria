/**
 * runLibrarian: run the maintenance pass on all vault pages.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import type { KnowledgePatch } from "@alexandria/contracts";
import { VaultPath, hashContent } from "@alexandria/domain";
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
import { approveAndCommit } from "./approve-and-commit.js";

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

/**
 * Attach the target's current bytes as the patch's base, when it has one.
 *
 * A create has no base, and an unreadable target is left unstamped rather than
 * failing the pass — the commit-time check simply has nothing to compare.
 */
async function withBaseHash(
  patch: KnowledgePatch,
  vault: KnowledgeVaultPort,
): Promise<KnowledgePatch> {
  if (patch.op === "create") return patch;
  const path = VaultPath.safeParse(patch.targetPath);
  if (!path.success) return patch;
  const current = await vault.getRawPage(path.data);
  if (!current.ok || current.value === undefined) return patch;
  return { ...patch, baseContentHash: hashContent(current.value) };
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
  const policy = ports.approvalMode ?? "human";

  if (options.dryRun) {
    return ok({
      candidatesFound,
      patchesGenerated,
      patchesSaved: 0,
      patches,
      skipped,
      saveErrors: [],
    });
  }

  let patchesSaved = 0;
  const savedPatches: KnowledgePatch[] = [];
  const saveErrors: string[] = [];

  const { writer, search, decisions } = ports;
  const canCommit = writer !== undefined && search !== undefined;

  // Stamped before anything is committed, not inside the commit loop: a patch
  // stamped after an earlier iteration already wrote to the same path would
  // record *that* write as its base, and the conflict check would then wave
  // through a patch that reverts it.
  const stamped: KnowledgePatch[] = [];
  for (const patch of patches) {
    stamped.push(await withBaseHash(patch, ports.vault));
  }

  for (const patch of stamped) {
    const saved = await ports.patches.savePatch(patch);
    if (!saved.ok) {
      saveErrors.push(`${patch.id}: ${saved.error.message}`);
      continue;
    }
    patchesSaved++;

    // Auto-approval has to reach Git. Flipping `state` to "approved" and
    // stopping would leave a patch no transport lists and no command commits.
    if (!shouldAutoApprove(patch.phase, policy) || !canCommit) {
      savedPatches.push(saved.value);
      continue;
    }

    const committed = await approveAndCommit(
      saved.value.id,
      "policy",
      `auto-approved by approvalMode=${policy}`,
      {
        patches: ports.patches,
        writer,
        vault: ports.vault,
        search,
        ...(decisions !== undefined ? { decisions } : {}),
      },
      { policyRule: `approvalMode=${policy}` },
    );
    if (!committed.ok) {
      saveErrors.push(`${patch.id}: ${committed.error.message}`);
      continue;
    }
    // A commit failure arrives inside an ok Result — see intake-source.ts.
    if (committed.value.commit.status === "failed") {
      saveErrors.push(
        `${patch.id}: approved but commit failed: ${committed.value.commit.error.message}`,
      );
      continue;
    }
    const reread = await ports.patches.getPatch(saved.value.id);
    savedPatches.push(reread.ok ? reread.value : saved.value);
  }

  // A partial failure is reported, not thrown away. Returning `err` here
  // discarded `savedPatches` — which by then can hold patches already
  // committed to Git — leaving the operator to reconstruct from `git log`
  // what actually landed. The transport decides the exit code.
  return ok({
    candidatesFound,
    patchesGenerated,
    patchesSaved,
    patches: savedPatches,
    skipped,
    saveErrors,
  });
}
