/**
 * runLibrarian: run the maintenance pass on all vault pages.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { err, ok, appError } from "@alexandria/errors";
import type { KnowledgePatch } from "@alexandria/contracts";
import { shouldAutoApprove } from "@alexandria/policy";
import type { ApprovalPolicy } from "@alexandria/policy";
import type { KnowledgeVaultPort, LibrarianPort, PatchStorePort } from "../ports.js";

export interface RunLibrarianPorts {
  vault: KnowledgeVaultPort;
  librarian: LibrarianPort;
  patches: PatchStorePort;
  approvalMode?: ApprovalPolicy;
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
  /** Save errors (empty on dry-run or full success). */
  saveErrors: string[];
}

export async function runLibrarian(
  ports: RunLibrarianPorts,
  options: RunLibrarianOptions = {},
): Promise<Result<RunLibrarianResult>> {
  const pagesResult = await ports.vault.listPages();
  if (!pagesResult.ok) return pagesResult;

  const runResult = await ports.librarian.runPass(pagesResult.value, options);
  if (!runResult.ok) return runResult;

  const { candidatesFound, patchesGenerated, patches } = runResult.value;
  const policy = ports.approvalMode ?? "human";

  if (options.dryRun) {
    return ok({
      candidatesFound,
      patchesGenerated,
      patchesSaved: 0,
      patches,
      saveErrors: [],
    });
  }

  let patchesSaved = 0;
  const savedPatches: KnowledgePatch[] = [];
  const saveErrors: string[] = [];

  for (const patch of patches) {
    const toSave = shouldAutoApprove(patch.phase, policy)
      ? { ...patch, state: "approved" as const }
      : patch;
    const saved = await ports.patches.savePatch(toSave);
    if (saved.ok) {
      patchesSaved++;
      savedPatches.push(saved.value);
    } else {
      saveErrors.push(`${patch.id}: ${saved.error.message}`);
    }
  }

  if (saveErrors.length > 0) {
    return err(
      appError(
        "INTERNAL_ERROR",
        `Librarian saved ${patchesSaved}/${patches.length} patches; ${saveErrors.length} failed`,
        { saveErrors, patchesSaved, patchesGenerated },
      ),
    );
  }

  return ok({
    candidatesFound,
    patchesGenerated,
    patchesSaved,
    patches: savedPatches,
    saveErrors,
  });
}
