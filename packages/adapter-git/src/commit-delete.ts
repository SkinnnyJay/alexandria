import type { StagedPatch } from "@alexandria/contracts";
import type { SimpleGit } from "simple-git";
import type { CommitTarget } from "./commit-write.js";
import {
  commitPath,
  HEAD,
  headSha,
  QUIET,
  requireNewHead,
} from "./git-commands.js";
import {
  baseConflict,
  restorePreWriteState,
  snapshotWorkingTree,
} from "./working-tree.js";

async function trackedAtHead(
  git: SimpleGit,
  patch: StagedPatch,
): Promise<boolean> {
  try {
    await git.raw(["cat-file", "-e", `${HEAD}:${patch.targetPath}`]);
    return true;
  } catch {
    return false;
  }
}

/** Runs inside the vault lock. Returns the commit that removed the page. */
export async function commitRemoval({
  git,
  identity,
  patch,
  absPath,
}: CommitTarget): Promise<string> {
  const headBefore = await headSha(git);
  const snapshot = await snapshotWorkingTree(absPath);

  const conflict = baseConflict(patch, snapshot);
  if (conflict !== null) throw conflict;

  try {
    await git.raw(["rm", QUIET, "--", patch.targetPath]);
  } catch (e) {
    if (headBefore !== null && !(await trackedAtHead(git, patch))) {
      return headBefore;
    }
    throw e;
  }

  try {
    const message = `[${patch.phase}] delete: ${patch.rationale}`;
    await commitPath(git, identity, message, patch.targetPath);
    return await requireNewHead(git, headBefore, patch.targetPath);
  } catch (e) {
    await restorePreWriteState(git, {
      relPath: patch.targetPath,
      absPath,
      snapshot,
      hasHead: headBefore !== null,
    }).catch(() => undefined);
    throw e;
  }
}
