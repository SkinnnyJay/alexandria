import { mkdir, writeFile } from "node:fs/promises";
import { errorMessage } from "@alexandria/errors";
import { dirname } from "node:path";
import type { StagedPatch } from "@alexandria/contracts";
import type { SimpleGit } from "simple-git";
import { ENCODING } from "./encoding.js";
import type { CommitIdentity } from "./git-commands.js";
import {
  commitPath,
  HEAD,
  headSha,
  lastCommitTouching,
  requireNewHead,
} from "./git-commands.js";
import type { PreWriteState } from "./working-tree.js";
import {
  baseConflict,
  restorePreWriteState,
  snapshotWorkingTree,
} from "./working-tree.js";

export interface CommitTarget {
  git: SimpleGit;
  identity: CommitIdentity;
  patch: StagedPatch;
  absPath: string;
}

async function matchesHead(
  git: SimpleGit,
  patch: StagedPatch,
): Promise<boolean> {
  try {
    const atHead = await git.show([`${HEAD}:${patch.targetPath}`]);
    return atHead === patch.proposedContent;
  } catch {
    return false;
  }
}

async function writeAndCommit(
  { git, identity, patch, absPath }: CommitTarget,
  headBefore: string | null,
): Promise<string> {
  await writeFile(absPath, patch.proposedContent, ENCODING);
  await git.raw(["add", "--", patch.targetPath]);
  const message = `[${patch.phase}] patch: ${patch.rationale}`;
  await commitPath(git, identity, message, patch.targetPath);
  return requireNewHead(git, headBefore, patch.targetPath);
}

/** Put the working tree back, then rethrow, noting if even that failed. */
async function compensate(
  git: SimpleGit,
  state: PreWriteState,
  cause: unknown,
): Promise<never> {
  const compensation = await restorePreWriteState(git, state).then(
    () => null,
    (c: unknown) => c,
  );
  if (compensation !== null) {
    throw new Error(
      `${errorMessage(cause)} [COMPENSATION_FAILED: ${state.relPath} may be left modified: ${errorMessage(compensation)}]`,
    );
  }
  throw cause;
}

/** Runs inside the vault lock. Returns the commit that holds the content. */
export async function commitContent(target: CommitTarget): Promise<string> {
  const { git, patch, absPath } = target;
  const headBefore = await headSha(git);
  const snapshot = await snapshotWorkingTree(absPath);

  const conflict = baseConflict(patch, snapshot);
  if (conflict !== null) throw conflict;

  await mkdir(dirname(absPath), { recursive: true });
  const state = { relPath: patch.targetPath, absPath, snapshot };

  try {
    return await writeAndCommit(target, headBefore);
  } catch (e) {
    if (headBefore !== null && (await matchesHead(git, patch))) {
      await restorePreWriteState(git, { ...state, hasHead: true }).catch(
        () => undefined,
      );
      // Record the commit that introduced this content, not the current HEAD.
      return (await lastCommitTouching(git, patch.targetPath)) ?? headBefore;
    }
    return compensate(git, { ...state, hasHead: headBefore !== null }, e);
  }
}
