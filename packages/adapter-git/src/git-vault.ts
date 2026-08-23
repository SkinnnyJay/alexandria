/**
 * Git-backed implementation of KnowledgeVaultPort and KnowledgeWriterPort.
 * Uses simple-git for all Git operations, async-mutex for write serialization.
 *
 * @packageDocumentation
 */
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";
import { Mutex, withTimeout, E_TIMEOUT } from "async-mutex";
import type { MutexInterface } from "async-mutex";
import { appError, err, ok } from "@alexandria/errors";
import type { AppError } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultPath, PageKind } from "@alexandria/domain";
import { DEFAULT_LOCK_TIMEOUT_SEC, hashContent } from "@alexandria/domain";
import type { KnowledgePage, StagedPatch } from "@alexandria/contracts";
import type {
  KnowledgeVaultPort,
  KnowledgeWriterPort,
} from "@alexandria/application";
import {
  parseFrontmatter,
  buildPage,
  resolveContainedPath,
} from "@alexandria/vault";
import type { VaultConfig } from "@alexandria/config";
import { createLogger } from "@alexandria/observability";
import { ensureVault } from "./ensure-vault.js";
import { withVaultFileLock } from "./vault-lock.js";

const log = createLogger("adapter-git");

/** Structural check: an object carrying an ErrorCode and a message. */
function isAppError(e: unknown): e is AppError {
  return (
    typeof e === "object" &&
    e !== null &&
    typeof (e as AppError).code === "string" &&
    typeof (e as AppError).message === "string"
  );
}

/** A full Git object name, as required by `KnowledgePatchSchema.commitSha`. */
const FULL_SHA = /^[0-9a-f]{40}$/;

/**
 * Descriptors held open at once while reading a vault.
 *
 * Chosen to keep the filesystem busy without approaching the process limit.
 * The gain is in overlapping latency, and that flattens out well before the
 * point where open descriptors become the problem.
 */
const LIST_PAGES_READ_CONCURRENCY = 16;

/** Map `items` through `fn`, at most `limit` at a time, preserving order. */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const i = next++;
        // Guarded because noUncheckedIndexedAccess widens the element type.
        const item = items[i];
        if (item === undefined) continue;
        out[i] = await fn(item);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

export class GitVaultAdapter
  implements KnowledgeVaultPort, KnowledgeWriterPort
{
  private readonly git: SimpleGit;
  private readonly mutex: MutexInterface;
  private readonly lockTimeoutMs: number;

  constructor(private readonly config: VaultConfig) {
    this.git = simpleGit(config.path);
    this.lockTimeoutMs =
      (config.lockTimeoutSec ?? DEFAULT_LOCK_TIMEOUT_SEC) * 1000;
    this.mutex = withTimeout(
      new Mutex(),
      this.lockTimeoutMs,
      new Error("VAULT_LOCK_TIMEOUT"),
    );
  }

  private resolvePath(path: string): Result<string> {
    return resolveContainedPath(this.config.path, path);
  }

  /** In-process mutex + cross-process file lock. */
  private async withTimedLock<T>(fn: () => Promise<T>): Promise<Result<T>> {
    try {
      const result = await this.mutex.runExclusive(() =>
        withVaultFileLock(this.config.path, this.lockTimeoutMs, fn),
      );
      return ok(result);
    } catch (e) {
      if (
        e === E_TIMEOUT ||
        (e instanceof Error && e.message.startsWith("VAULT_LOCK_TIMEOUT"))
      ) {
        return err(
          appError(
            "VAULT_LOCK_TIMEOUT",
            `Vault lock not acquired within ${this.config.lockTimeoutSec}s`,
          ),
        );
      }
      // An AppError thrown from inside the locked section already says what
      // went wrong; re-labelling it VAULT_COMMIT_CONFLICT would lose that.
      if (isAppError(e)) return err(e);
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("VAULT_COMMIT_CONFLICT", msg));
    }
  }

  /**
   * The patch's recorded base no longer matches what is on disk.
   *
   * Checked here, inside the vault lock, rather than by the caller: two
   * approvals racing on the same page both pass an unlocked pre-check, and the
   * second write then reverts the first. Returns null when the patch records
   * no base (a create, or a patch from before the field existed).
   */
  private baseConflict(
    patch: StagedPatch,
    onDisk: Buffer | null,
  ): AppError | null {
    if (patch.baseContentHash === undefined) return null;

    if (onDisk === null) {
      return appError(
        "PATCH_CONFLICT",
        `Patch ${patch.id} targets ${patch.targetPath}, which no longer exists. ` +
          `Re-stage it against the current vault.`,
      );
    }

    const actual = hashContent(onDisk.toString("utf-8"));
    if (actual === patch.baseContentHash) return null;

    return appError(
      "PATCH_CONFLICT",
      `${patch.targetPath} changed after patch ${patch.id} was staged. ` +
        `Committing it would revert that change — re-stage the patch against ` +
        `the current page.`,
      { expected: patch.baseContentHash, actual },
    );
  }

  async getPage(path: VaultPath): Promise<Result<KnowledgePage>> {
    const abs = this.resolvePath(path);
    if (!abs.ok) return abs;

    let content: string;
    try {
      content = await readFile(abs.value, "utf-8");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError("PAGE_NOT_FOUND", `Page not found at ${path}: ${msg}`),
      );
    }

    const parsed = parseFrontmatter(content);
    if (!parsed.ok) return parsed;

    return buildPage(parsed.value.frontmatter, parsed.value.body);
  }

  async listPages(filter?: {
    kind?: PageKind;
    tags?: string[];
  }): Promise<Result<KnowledgePage[]>> {
    let lsOutput: string;
    try {
      lsOutput = await this.git.raw(["ls-files", "--cached", "--full-name"]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError("VAULT_NOT_INITIALIZED", `git ls-files failed: ${msg}`),
      );
    }

    const mdFiles = lsOutput
      .split("\n")
      .map((f) => f.trim())
      .filter((f) => f.endsWith(".md") && f.length > 0);

    // Read the files concurrently, parse them in order.
    //
    // These were read one at a time, which on a vault of several thousand
    // pages is several thousand serial round trips to the filesystem for work
    // that has no ordering constraint. Bounded rather than unbounded: a plain
    // Promise.all over every path opens as many descriptors as the vault has
    // pages and trades one bottleneck for EMFILE.
    const contents = await mapWithConcurrency(
      mdFiles,
      LIST_PAGES_READ_CONCURRENCY,
      async (relPath) => {
        const abs = this.resolvePath(relPath);
        if (!abs.ok) {
          log.warn(
            { relPath, error: abs.error.message },
            "Skipping unsafe path",
          );
          return null;
        }
        try {
          return await readFile(abs.value, "utf-8");
        } catch {
          log.warn({ relPath }, "Skipping unreadable file");
          return null;
        }
      },
    );

    const pages: KnowledgePage[] = [];
    for (const [i, relPath] of mdFiles.entries()) {
      const content = contents[i];
      if (content === null || content === undefined) continue;

      const parsed = parseFrontmatter(content);
      if (!parsed.ok) {
        log.warn(
          { relPath, error: parsed.error.message },
          "Skipping unparseable file",
        );
        continue;
      }

      const page = buildPage(parsed.value.frontmatter, parsed.value.body);
      if (!page.ok) {
        log.warn(
          { relPath, error: page.error.message },
          "Skipping invalid page",
        );
        continue;
      }

      if (filter !== undefined) {
        if (filter.kind !== undefined && page.value.kind !== filter.kind) {
          continue;
        }
        if (filter.tags !== undefined && filter.tags.length > 0) {
          const pageTags = new Set(page.value.tags);
          const hasAll = filter.tags.every((t) => pageTags.has(t));
          if (!hasAll) continue;
        }
      }

      pages.push(page.value);
    }

    return ok(pages);
  }

  async pageExists(path: VaultPath): Promise<boolean> {
    const abs = this.resolvePath(path);
    if (!abs.ok) return false;
    return readFile(abs.value, "utf-8")
      .then(() => true)
      .catch(() => false);
  }

  async getRawPage(path: VaultPath): Promise<Result<string | undefined>> {
    const abs = this.resolvePath(path);
    if (!abs.ok) return abs;
    try {
      return ok(await readFile(abs.value, "utf-8"));
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "EISDIR") return ok(undefined);
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("PAGE_NOT_FOUND", `Could not read ${path}: ${msg}`));
    }
  }

  async getHeadSha(): Promise<Result<string>> {
    try {
      const logResult = await this.git.log({ maxCount: 1 });
      if (logResult.latest === null) {
        return ok("");
      }
      return ok(logResult.latest.hash);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("VAULT_NOT_INITIALIZED", `git log failed: ${msg}`));
    }
  }

  /** Resolved HEAD, or null for a repository with zero commits. */
  private async headSha(): Promise<string | null> {
    try {
      const sha = (await this.git.revparse(["HEAD"])).trim();
      return FULL_SHA.test(sha) ? sha : null;
    } catch {
      return null;
    }
  }

  /**
   * Undo exactly what this call did — no more.
   *
   * Restoring to HEAD would be wrong: the path may have held an untracked file
   * or an uncommitted local modification that this operation never owned, and
   * `git checkout HEAD -- <path>` would silently destroy it. So we replay the
   * pre-write snapshot instead, and un-stage with `reset` (which leaves the
   * working tree alone) rather than `checkout` (which does not).
   */
  private async restorePreWriteState(
    relPath: string,
    absPath: string,
    snapshot: Buffer | null,
    hasHead: boolean,
  ): Promise<void> {
    try {
      // Undo our `git add` only. With no HEAD to reset against, drop the entry.
      await this.git.raw(
        hasHead
          ? ["reset", "--quiet", "HEAD", "--", relPath]
          : ["rm", "--cached", "--quiet", "--", relPath],
      );
    } catch {
      // Never reached the index: nothing to un-stage.
    }

    if (snapshot === null) {
      await rm(absPath, { force: true });
    } else {
      await writeFile(absPath, snapshot);
    }
  }

  /**
   * True when the patch would be a no-op: HEAD already holds exactly this
   * content at this path. Distinguishes "nothing to commit" from a hook veto.
   */
  private async matchesHead(patch: StagedPatch): Promise<boolean> {
    try {
      const atHead = await this.git.show([`HEAD:${patch.targetPath}`]);
      return atHead === patch.proposedContent;
    } catch {
      return false;
    }
  }

  /** Working-tree bytes at `absPath`, or null when the file does not exist. */
  private async snapshotWorkingTree(absPath: string): Promise<Buffer | null> {
    try {
      return await readFile(absPath);
    } catch {
      return null;
    }
  }

  async commitPatch(
    patch: StagedPatch,
  ): Promise<Result<{ commitSha: string }>> {
    const abs = this.resolvePath(patch.targetPath);
    if (!abs.ok) return abs;

    // `rename` is declared by PatchOp but has no source and no target field to
    // rename *to*. Writing proposedContent would create the new path and leave
    // the old one — worse than refusing.
    if (patch.op === "rename") {
      return err(
        appError(
          "NOT_IMPLEMENTED",
          `Patch op "rename" is not supported by the Git writer`,
        ),
      );
    }

    if (patch.op === "delete") {
      return this.commitDeletion(patch, abs.value);
    }

    const locked = await this.withTimedLock(async () => {
      // Recorded from HEAD rather than from `patch.op`: the patch's own idea of
      // create-vs-update is a claim, HEAD is the fact. `headBefore` is null for
      // a repository with zero commits, which `ensureVault` can leave behind.
      const headBefore = await this.headSha();
      // Snapshot what is on disk *now*, not what HEAD says. The path may hold
      // an untracked file or an uncommitted edit this operation does not own.
      const snapshot = await this.snapshotWorkingTree(abs.value);

      const conflict = this.baseConflict(patch, snapshot);
      if (conflict !== null) throw conflict;

      await mkdir(dirname(abs.value), { recursive: true });

      try {
        await writeFile(abs.value, patch.proposedContent, "utf-8");
        await this.git.add(patch.targetPath);
        // Identity is applied per-commit with `-c`, not left to repo config.
        // `ensureVault` only runs on `vault:init`, so a vault Alexandria did
        // not create would otherwise commit under the machine's git identity
        // and silently ignore `vault.authorName` / `vault.authorEmail`.
        // Pathspec-scoped too: a bare `git commit` sweeps everything staged, so
        // an unrelated externally-staged file would be folded into this commit
        // while the compensation below only knows about one path.
        await this.git.raw([
          "-c",
          `user.name=${this.config.authorName}`,
          "-c",
          `user.email=${this.config.authorEmail}`,
          "commit",
          "-m",
          `[${patch.phase}] patch: ${patch.rationale}`,
          "--",
          patch.targetPath,
        ]);

        const sha = (await this.headSha()) ?? "";
        // HEAD advancing is the only trustworthy success signal: a hook veto or
        // an empty commit can leave git exiting quietly.
        if (!FULL_SHA.test(sha) || sha === headBefore) {
          throw new Error(
            `git commit did not advance HEAD for ${patch.targetPath} ` +
              `(rejected by a hook or by policy)`,
          );
        }
        return sha;
      } catch (e) {
        // Re-committing byte-identical content is a benign no-op, not a
        // rejection — git simply produces nothing. Distinguish it before
        // treating the failure as real, so the operator is not sent hunting
        // for a hook that does not exist.
        if (headBefore !== null && (await this.matchesHead(patch))) {
          await this.restorePreWriteState(
            patch.targetPath,
            abs.value,
            snapshot,
            true,
          ).catch(() => undefined);
          // The commit that introduced this content, not whatever HEAD is now:
          // recording HEAD would point a reviewer at a commit that does not
          // touch this path.
          return (
            (await this.lastCommitTouching(patch.targetPath)) ?? headBefore
          );
        }
        const compensation = await this.restorePreWriteState(
          patch.targetPath,
          abs.value,
          snapshot,
          headBefore !== null,
        ).then(
          () => null,
          (c: unknown) => c,
        );
        if (compensation !== null) {
          const original = e instanceof Error ? e.message : String(e);
          const failure =
            compensation instanceof Error
              ? compensation.message
              : String(compensation);
          // Original cause first — the compensation failure is additional bad
          // news, not a replacement for why the commit failed.
          throw new Error(
            `${original} [COMPENSATION_FAILED: ${patch.targetPath} may be left modified: ${failure}]`,
          );
        }
        throw e;
      }
    });

    if (!locked.ok) return locked;
    return ok({ commitSha: locked.value });
  }

  /**
   * Remove the page from Git.
   *
   * `op: "delete"` used to fall through to the write path, which *created* the
   * file it was meant to remove. Deleting a path that is not tracked is a
   * no-op, not an error: the desired end state is already true.
   */
  private async commitDeletion(
    patch: StagedPatch,
    absPath: string,
  ): Promise<Result<{ commitSha: string }>> {
    const locked = await this.withTimedLock(async () => {
      const headBefore = await this.headSha();
      const snapshot = await this.snapshotWorkingTree(absPath);

      const conflict = this.baseConflict(patch, snapshot);
      if (conflict !== null) throw conflict;

      try {
        await this.git.raw(["rm", "--quiet", "--", patch.targetPath]);
      } catch (e) {
        if (headBefore !== null && !(await this.trackedAtHead(patch))) {
          return headBefore; // already absent — nothing to remove
        }
        throw e;
      }

      try {
        await this.git.raw([
          "-c",
          `user.name=${this.config.authorName}`,
          "-c",
          `user.email=${this.config.authorEmail}`,
          "commit",
          "-m",
          `[${patch.phase}] delete: ${patch.rationale}`,
          "--",
          patch.targetPath,
        ]);
        const sha = (await this.headSha()) ?? "";
        if (!FULL_SHA.test(sha) || sha === headBefore) {
          throw new Error(
            `git commit did not advance HEAD for ${patch.targetPath} ` +
              `(rejected by a hook or by policy)`,
          );
        }
        return sha;
      } catch (e) {
        await this.restorePreWriteState(
          patch.targetPath,
          absPath,
          snapshot,
          headBefore !== null,
        ).catch(() => undefined);
        throw e;
      }
    });

    if (!locked.ok) return locked;
    return ok({ commitSha: locked.value });
  }

  /** The most recent commit that changed `relPath`, or null if none does. */
  private async lastCommitTouching(relPath: string): Promise<string | null> {
    try {
      const sha = (
        await this.git.raw(["rev-list", "-1", "HEAD", "--", relPath])
      ).trim();
      return FULL_SHA.test(sha) ? sha : null;
    } catch {
      return null;
    }
  }

  /** True when `targetPath` exists in HEAD. */
  private async trackedAtHead(patch: StagedPatch): Promise<boolean> {
    try {
      await this.git.raw(["cat-file", "-e", `HEAD:${patch.targetPath}`]);
      return true;
    } catch {
      return false;
    }
  }

  async initVault(path: string): Promise<Result<void>> {
    const config: VaultConfig = {
      path,
      authorName: this.config.authorName,
      authorEmail: this.config.authorEmail,
      branch: this.config.branch,
      lockTimeoutSec: this.config.lockTimeoutSec,
    };
    return ensureVault(config);
  }
}
