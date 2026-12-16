/**
 * Initialize a Git vault directory (idempotent).
 * Creates the directory, runs `git init`, sets author config, and writes
 * a .gitignore. Safe to call on an existing repo.
 *
 * @packageDocumentation
 */
import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import { join } from "node:path";
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultConfig } from "@alexandria/config";
import type { SimpleGit } from "simple-git";
import { ENCODING } from "./encoding.js";
import { commitPath } from "./git-commands.js";
import { errorMessage } from "./messages.js";
import { openGit } from "./open-git.js";

const GITIGNORE = ".gitignore";

const REQUIRED_GITIGNORE_ENTRIES = [
  ".tmp/",
  ".logs/",
  "node_modules/",
  ".alexandria/",
] as const;

const DEFAULT_GITIGNORE = `${REQUIRED_GITIGNORE_ENTRIES.join("\n")}\n`;

/**
 * Ensure required ignore entries exist. Returns true when the file was created or updated.
 */
export function mergeRequiredGitignore(existing: string | undefined): {
  content: string;
  changed: boolean;
} {
  if (existing === undefined) {
    return { content: DEFAULT_GITIGNORE, changed: true };
  }

  const lines = existing.split(/\r?\n/);
  const present = new Set(
    lines.map((l) => l.trim()).filter((l) => l.length > 0),
  );
  const missing = REQUIRED_GITIGNORE_ENTRIES.filter((e) => !present.has(e));
  if (missing.length === 0) {
    return {
      content: existing.endsWith("\n") ? existing : `${existing}\n`,
      changed: false,
    };
  }

  const base =
    existing.endsWith("\n") || existing.length === 0
      ? existing
      : `${existing}\n`;
  return { content: `${base}${missing.join("\n")}\n`, changed: true };
}

async function checkoutBranch(git: SimpleGit, branch: string): Promise<void> {
  const branches = await git.branchLocal();
  if (branches.current === branch) return;
  if (branches.all.includes(branch)) {
    await git.checkout(branch);
  } else {
    await git.checkoutLocalBranch(branch);
  }
}

async function updateGitignore(
  git: SimpleGit,
  config: VaultConfig,
): Promise<void> {
  const gitignorePath = join(config.path, GITIGNORE);
  const gitignoreExists = await access(gitignorePath)
    .then(() => true)
    .catch(() => false);
  const existing = gitignoreExists
    ? await readFile(gitignorePath, ENCODING)
    : undefined;
  const { content, changed } = mergeRequiredGitignore(existing);
  if (!changed) return;

  await writeFile(gitignorePath, content, ENCODING);
  await git.add(GITIGNORE);
  const message = gitignoreExists
    ? "chore: ensure vault gitignore entries"
    : "chore: initialize vault";
  // Pathspec-scoped: never sweep up the operator's staged files or rewrite their repo config.
  await commitPath(git, config, message, GITIGNORE);
}

/**
 * Ensure the vault at `config.path` is a valid initialized Git repository.
 * Idempotent: safe to call on already-initialized vaults.
 */
export async function ensureVault(config: VaultConfig): Promise<Result<void>> {
  try {
    await mkdir(config.path, { recursive: true });
    const git = openGit(config.path);
    await git.init();
    await checkoutBranch(git, config.branch);
    await updateGitignore(git, config);
    return ok(undefined);
  } catch (e) {
    return err(
      appError(
        ErrorCode.enum.VAULT_NOT_INITIALIZED,
        `Failed to initialize vault: ${errorMessage(e)}`,
      ),
    );
  }
}
