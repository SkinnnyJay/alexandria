import type { SimpleGit } from "simple-git";

export const HEAD = "HEAD";
export const QUIET = "--quiet";

const FULL_SHA = /^[0-9a-f]{40}$/;

export interface CommitIdentity {
  authorName: string;
  authorEmail: string;
}

/**
 * Commit one path with a per-commit identity: never use the machine's git
 * identity or commit unrelated staged files.
 */
export async function commitPath(
  git: SimpleGit,
  identity: CommitIdentity,
  message: string,
  path: string,
): Promise<void> {
  await git.raw([
    "-c",
    `user.name=${identity.authorName}`,
    "-c",
    `user.email=${identity.authorEmail}`,
    "commit",
    "-m",
    message,
    "--",
    path,
  ]);
}

export async function headSha(git: SimpleGit): Promise<string | null> {
  try {
    const sha = (await git.revparse([HEAD])).trim();
    return FULL_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

export async function lastCommitTouching(
  git: SimpleGit,
  relPath: string,
): Promise<string | null> {
  try {
    const sha = (await git.raw(["rev-list", "-1", HEAD, "--", relPath])).trim();
    return FULL_SHA.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

/** HEAD advancing is the only trustworthy success signal. */
export async function requireNewHead(
  git: SimpleGit,
  headBefore: string | null,
  targetPath: string,
): Promise<string> {
  const sha = (await headSha(git)) ?? "";
  if (!FULL_SHA.test(sha) || sha === headBefore) {
    throw new Error(
      `git commit did not advance HEAD for ${targetPath} ` +
        `(rejected by a hook or by policy)`,
    );
  }
  return sha;
}
