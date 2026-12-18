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
import { err, appError, ok, ErrorCode } from "@alexandria/errors";
import { PatchOp, StagedPatchSchema } from "@alexandria/contracts";
import type { StagedPatch } from "@alexandria/contracts";
import type { PageId, PatchId } from "@alexandria/domain";
import { KnowledgeState, VaultPath } from "@alexandria/domain";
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

/**
 * Claim the patch before the git write: a concurrent reject then fails
 * instead of landing between the commit and the state update.
 */
async function writeClaimed(
  id: PatchId,
  staged: StagedPatch,
  ports: CommitPatchPorts,
): Promise<Result<{ commitSha: string }>> {
  const claimed = await ports.patches.updatePatchState(
    id,
    KnowledgeState.enum.committing,
    undefined,
    KnowledgeState.enum.approved,
  );
  if (!claimed.ok) return claimed;

  const written = await ports.writer.commitPatch(staged);
  if (!written.ok) {
    // Nothing reached git, so hand the patch back for a retry.
    await ports.patches.updatePatchState(
      id,
      KnowledgeState.enum.approved,
      undefined,
      KnowledgeState.enum.committing,
    );
  }
  return written;
}

export async function commitPatch(
  id: PatchId,
  ports: CommitPatchPorts,
): Promise<Result<{ commitSha: string; indexWarning?: string }>> {
  const patchResult = await ports.patches.getPatch(id);
  if (!patchResult.ok) return patchResult;

  const patch = patchResult.value;

  if (patch.state !== KnowledgeState.enum.approved) {
    return err(
      appError(
        ErrorCode.enum.PATCH_APPROVAL_REQUIRED,
        `Patch ${id} must be approved before it can be committed (got '${patch.state}')`,
      ),
    );
  }

  const stagedParsed = StagedPatchSchema.safeParse(patch);

  if (!stagedParsed.success) {
    return err(
      appError(
        ErrorCode.enum.PATCH_INVALID,
        `StagedPatch validation failed: ${stagedParsed.error.message}`,
      ),
    );
  }

  const commitResult = await writeClaimed(id, stagedParsed.data, ports);
  if (!commitResult.ok) return commitResult;

  const { commitSha } = commitResult.value;

  const stateUpdate = await ports.patches.updatePatchState(
    id,
    KnowledgeState.enum.committed,
    { commitSha },
    KnowledgeState.enum.committing,
  );
  if (!stateUpdate.ok) {
    // Git already holds the commit, so the error must carry its sha.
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

async function updateIndexAfterCommit(
  ports: CommitPatchPorts,
  op: string,
  targetPath: string,
  targetPageId: PageId | undefined,
): Promise<Result<void>> {
  if (op === PatchOp.enum.delete) {
    if (targetPageId === undefined) return ok(undefined);
    return ports.search.removeFromIndex(targetPageId);
  }

  const pathParsed = VaultPath.safeParse(targetPath);
  if (!pathParsed.success) {
    return err(
      appError(
        ErrorCode.enum.VAULT_PATH_VIOLATION,
        `Invalid target path: ${targetPath}`,
      ),
    );
  }

  const pageResult = await ports.vault.getPage(pathParsed.data);
  if (!pageResult.ok) return pageResult;

  return ports.search.indexPage(pageResult.value);
}
