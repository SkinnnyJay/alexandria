/**
 * Patch read paths: list by state, and fetch one for review.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { KnowledgePatch } from "@alexandria/contracts";
import { PatchOp } from "@alexandria/contracts";
import type { KnowledgeState } from "@alexandria/domain";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";
import type { PatchId } from "@alexandria/domain";
import { VaultPath, unifiedDiff } from "@alexandria/domain";
import type { PatchStorePort, KnowledgeVaultPort } from "../ports.js";

export async function listPatches(
  ports: { patches: PatchStorePort },
  state: KnowledgeState = "staged",
): Promise<Result<KnowledgePatch[]>> {
  return ports.patches.listPatchesByState(state);
}

/**
 * One patch, for review before approving it.
 */
export async function getPatch(
  id: PatchId,
  ports: { patches: PatchStorePort },
): Promise<Result<KnowledgePatch>> {
  return ports.patches.getPatch(id);
}

export interface PatchReview {
  patch: KnowledgePatch;
  /** Unified diff of the vault's current bytes → `patch.proposedContent`. */
  diff: string;
  /** Whether the target path currently exists in the vault. */
  targetExists: boolean;
}

/**
 * A patch plus the diff a reviewer needs to approve it.
 *
 * Computed against the file as it stands *now*, not against a re-serialization
 * of the parsed page and not against whatever the vault held when the patch was
 * staged. Diffing two normalized renderings cancels out every difference the
 * writer itself introduces — key reordering, quoting, trailing newlines — so a
 * reviewer would approve a one-line change and get a whole-file rewrite. It
 * also means a patch staged against a page that has since moved on shows the
 * delta that would actually be applied.
 */
export async function reviewPatch(
  id: PatchId,
  ports: { patches: PatchStorePort; vault: KnowledgeVaultPort },
): Promise<Result<PatchReview>> {
  const patch = await ports.patches.getPatch(id);
  if (!patch.ok) return patch;

  const path = VaultPath.safeParse(patch.value.targetPath);
  if (!path.success) {
    return err(
      appError(
        ErrorCode.enum.VAULT_PATH_VIOLATION,
        `Patch ${id} targets an invalid path: ${patch.value.targetPath}`,
      ),
    );
  }

  const current = await ports.vault.getRawPage(path.data);
  if (!current.ok) return current;

  const before = current.value ?? "";
  const after =
    patch.value.op === PatchOp.enum.delete ? "" : patch.value.proposedContent;

  return ok({
    patch: patch.value,
    diff: unifiedDiff(before, after, patch.value.targetPath),
    targetExists: current.value !== undefined,
  });
}
