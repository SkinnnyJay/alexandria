/**
 * commitPatch: validate an approved patch and write it to the Git vault.
 *
 * Flow:
 *   load patch → assert state → coerce to StagedPatch → git commit →
 *   mark committed → incremental index update
 *
 * Index failure after a successful commit does not roll back Git; the error
 * includes commitSha so callers can recover via index:rebuild.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { err, appError, ok } from "@alexandria/errors";
import { StagedPatchSchema } from "@alexandria/contracts";
import type { PageId, PatchId } from "@alexandria/domain";
import { VaultPath } from "@alexandria/domain";
import type {
  PatchStorePort,
  KnowledgeWriterPort,
  KnowledgeVaultPort,
  SearchPort,
} from "../ports.js";

export interface CommitPatchPorts {
  patches: PatchStorePort;
  writer: KnowledgeWriterPort;
  vault: KnowledgeVaultPort;
  search: SearchPort;
}

export async function commitPatch(
  id: PatchId,
  ports: CommitPatchPorts,
): Promise<Result<{ commitSha: string; indexWarning?: string }>> {
  const patchResult = await ports.patches.getPatch(id);
  if (!patchResult.ok) return patchResult;

  const patch = patchResult.value;

  if (patch.state !== "approved") {
    return err(
      appError(
        "PATCH_APPROVAL_REQUIRED",
        `Patch ${id} must be approved before it can be committed (got '${patch.state}')`,
      ),
    );
  }

  const stagedParsed = StagedPatchSchema.safeParse(patch);

  if (!stagedParsed.success) {
    return err(
      appError(
        "PATCH_INVALID",
        `StagedPatch validation failed: ${stagedParsed.error.message}`,
      ),
    );
  }

  const commitResult = await ports.writer.commitPatch(stagedParsed.data);
  if (!commitResult.ok) return commitResult;

  const { commitSha } = commitResult.value;

  const stateUpdate = await ports.patches.updatePatchState(id, "committed", {
    commitSha,
  });
  if (!stateUpdate.ok) {
    // Git already holds the commit. Returning the bare store error would drop
    // the sha on the floor and leave the patch looking un-committed with no way
    // to find what landed, so carry it in the message and the details.
    return err(
      appError(
        stateUpdate.error.code,
        `Committed ${commitSha} but recording the patch state failed: ` +
          `${stateUpdate.error.message}. The commit is in Git; the patch row is stale.`,
        { ...(stateUpdate.error.details ?? {}), commitSha },
      ),
    );
  }

  const indexed = await updateIndexAfterCommit(
    ports,
    patch.op,
    patch.targetPath,
    patch.targetPageId,
  );
  if (!indexed.ok) {
    return ok({
      commitSha,
      indexWarning: `Committed ${commitSha} but index update failed: ${indexed.error.message}. Run index:rebuild.`,
    });
  }

  return ok({ commitSha });
}

// Optimistic concurrency lives in the writer (`GitVaultAdapter.commitPatch`),
// not here: the check has to happen inside the vault lock, or two approvals
// racing on the same page both pass it and the second reverts the first.

async function updateIndexAfterCommit(
  ports: CommitPatchPorts,
  op: string,
  targetPath: string,
  targetPageId: PageId | undefined,
): Promise<Result<void>> {
  if (op === "delete") {
    if (targetPageId === undefined) return ok(undefined);
    return ports.search.removeFromIndex(targetPageId);
  }

  const pathParsed = VaultPath.safeParse(targetPath);
  if (!pathParsed.success) {
    return err(
      appError("VAULT_PATH_VIOLATION", `Invalid target path: ${targetPath}`),
    );
  }

  const pageResult = await ports.vault.getPage(pathParsed.data);
  if (!pageResult.ok) return pageResult;

  return ports.search.indexPage(pageResult.value);
}
