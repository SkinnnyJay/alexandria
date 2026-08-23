/**
 * Initialize a Git vault directory (idempotent).
 * Creates the directory, runs `git init`, sets author config, and writes
 * a .gitignore. Safe to call on an existing repo.
 *
 * @packageDocumentation
 */
import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import { join } from "node:path";
import { simpleGit } from "simple-git";
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultConfig } from "@alexandria/config";

/** Paths that must never enter the Git source of truth. */
const REQUIRED_GITIGNORE_ENTRIES = [
  ".tmp/",
  ".logs/",
  "node_modules/",
  ".alexandria/",
] as const;

const DEFAULT_GITIGNORE = REQUIRED_GITIGNORE_ENTRIES.join("\n") + "\n";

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

/**
 * Ensure the vault at `config.path` is a valid initialized Git repository.
 * Idempotent: safe to call on already-initialized vaults.
 */
export async function ensureVault(config: VaultConfig): Promise<Result<void>> {
  try {
    await mkdir(config.path, { recursive: true });

    const git = simpleGit(config.path);
    await git.init();
    const branches = await git.branchLocal();
    if (branches.current !== config.branch) {
      if (branches.all.includes(config.branch)) {
        await git.checkout(config.branch);
      } else {
        await git.checkoutLocalBranch(config.branch);
      }
    }
    const gitignorePath = join(config.path, ".gitignore");
    const gitignoreExists = await access(gitignorePath)
      .then(() => true)
      .catch(() => false);

    const existing = gitignoreExists
      ? await readFile(gitignorePath, "utf-8")
      : undefined;
    const { content, changed } = mergeRequiredGitignore(existing);

    if (changed) {
      await writeFile(gitignorePath, content, "utf-8");
      await git.add(".gitignore");
      const message = gitignoreExists
        ? "chore: ensure vault gitignore entries"
        : "chore: initialize vault";
      // Pathspec-scoped and with a per-commit identity, exactly as
      // `GitVaultAdapter.commitPatch` does: `vault:init` is documented as safe
      // to run on an existing repo, and a bare `git commit` there would sweep
      // whatever the operator had already staged into Alexandria's commit.
      // The identity is passed with `-c` rather than written into the repo's
      // persistent `.git/config`, which is not Alexandria's to change.
      await git.raw([
        "-c",
        `user.name=${config.authorName}`,
        "-c",
        `user.email=${config.authorEmail}`,
        "commit",
        "-m",
        message,
        "--",
        ".gitignore",
      ]);
    }

    return ok(undefined);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(
      appError("VAULT_NOT_INITIALIZED", `Failed to initialize vault: ${msg}`),
    );
  }
}
