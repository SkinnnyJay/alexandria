import { readFile, rm, writeFile } from "node:fs/promises";
import type { StagedPatch } from "@alexandria/contracts";
import { hashContent } from "@alexandria/domain";
import type { AppError } from "@alexandria/errors";
import { appError, ErrorCode } from "@alexandria/errors";
import type { SimpleGit } from "simple-git";
import { ENCODING } from "./encoding.js";
import { HEAD, QUIET } from "./git-commands.js";

// Checked inside the vault lock so two approvals cannot both pass and overwrite each other.
export function baseConflict(
  patch: StagedPatch,
  onDisk: Buffer | null,
): AppError | null {
  if (patch.baseContentHash === undefined) return null;

  if (onDisk === null) {
    return appError(
      ErrorCode.enum.PATCH_CONFLICT,
      `Patch ${patch.id} targets ${patch.targetPath}, which no longer exists. ` +
        `Re-stage it against the current vault.`,
    );
  }

  const actual = hashContent(onDisk.toString(ENCODING));
  if (actual === patch.baseContentHash) return null;

  return appError(
    ErrorCode.enum.PATCH_CONFLICT,
    `${patch.targetPath} changed after patch ${patch.id} was staged. ` +
      `Committing it would revert that change — re-stage the patch against ` +
      `the current page.`,
    { expected: patch.baseContentHash, actual },
  );
}

export async function snapshotWorkingTree(
  absPath: string,
): Promise<Buffer | null> {
  try {
    return await readFile(absPath);
  } catch {
    return null;
  }
}

export interface PreWriteState {
  relPath: string;
  absPath: string;
  snapshot: Buffer | null;
  hasHead: boolean;
}

// Undo only what this call did. Restoring to HEAD could destroy untracked or uncommitted work.
export async function restorePreWriteState(
  git: SimpleGit,
  { relPath, absPath, snapshot, hasHead }: PreWriteState,
): Promise<void> {
  try {
    await git.raw(
      hasHead
        ? ["reset", QUIET, HEAD, "--", relPath]
        : ["rm", "--cached", QUIET, "--", relPath],
    );
  } catch {
    // Nothing was staged for this path.
  }

  if (snapshot === null) {
    await rm(absPath, { force: true });
  } else {
    await writeFile(absPath, snapshot);
  }
}
