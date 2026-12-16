/**
 * Git-backed implementation of KnowledgeVaultPort and KnowledgeWriterPort.
 * Uses simple-git for all Git operations, async-mutex for write serialization.
 *
 * @packageDocumentation
 */
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import type { SimpleGit } from "simple-git";
import { Mutex, withTimeout, E_TIMEOUT } from "async-mutex";
import type { MutexInterface } from "async-mutex";
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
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
import { openGit } from "./open-git.js";
import { withVaultFileLock } from "./vault-lock.js";

const log = createLogger("adapter-git");

function isAppError(e: unknown): e is AppError {
  return (
    typeof e === "object" &&
    e !== null &&
    typeof (e as AppError).code === "string" &&
    typeof (e as AppError).message === "string"
  );
}

const FULL_SHA = /^[0-9a-f]{40}$/;

// Bounds how many raw documents are resident at once.
const LIST_PAGES_READ_CONCURRENCY = 16;

export class GitVaultAdapter
  implements KnowledgeVaultPort, KnowledgeWriterPort
{
  private readonly git: SimpleGit;
  private readonly mutex: MutexInterface;
  private readonly lockTimeoutMs: number;

  constructor(private readonly config: VaultConfig) {
    this.git = openGit(config.path);
    this.lockTimeoutMs =
      (config.lockTimeoutSec ?? DEFAULT_LOCK_TIMEOUT_SEC) * 1000;
    this.mutex = withTimeout(
      new Mutex(),
      this.lockTimeoutMs,
      new Error(ErrorCode.enum.VAULT_LOCK_TIMEOUT),
    );
  }

  private resolvePath(path: string): Result<string> {
    return resolveContainedPath(this.config.path, path);
  }

  private async withTimedLock<T>(fn: () => Promise<T>): Promise<Result<T>> {
    try {
      const result = await this.mutex.runExclusive(() =>
        withVaultFileLock(this.config.path, this.lockTimeoutMs, fn),
      );
      return ok(result);
    } catch (e) {
      if (
        e === E_TIMEOUT ||
        (e instanceof Error &&
          e.message.startsWith(ErrorCode.enum.VAULT_LOCK_TIMEOUT))
      ) {
        return err(
          appError(
            ErrorCode.enum.VAULT_LOCK_TIMEOUT,
            `Vault lock not acquired within ${this.config.lockTimeoutSec}s`,
          ),
        );
      }
      if (isAppError(e)) return err(e);
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError(ErrorCode.enum.VAULT_COMMIT_CONFLICT, msg));
    }
  }

  // Checked inside the vault lock so two approvals cannot both pass and overwrite each other.
  private baseConflict(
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

    const actual = hashContent(onDisk.toString("utf-8"));
    if (actual === patch.baseContentHash) return null;

    return appError(
      ErrorCode.enum.PATCH_CONFLICT,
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
        appError(
          ErrorCode.enum.PAGE_NOT_FOUND,
          `Page not found at ${path}: ${msg}`,
        ),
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
        appError(
          ErrorCode.enum.VAULT_NOT_INITIALIZED,
          `git ls-files failed: ${msg}`,
        ),
      );
    }

    const mdFiles = lsOutput
      .split("\n")
      .map((f) => f.trim())
      .filter((f) => f.endsWith(".md") && f.length > 0);

    const readOne = async (relPath: string): Promise<string | null> => {
      const abs = this.resolvePath(relPath);
      if (!abs.ok) {
        log.warn({ relPath, error: abs.error.message }, "Skipping unsafe path");
        return null;
      }
      try {
        return await readFile(abs.value, "utf-8");
      } catch {
        log.warn({ relPath }, "Skipping unreadable file");
        return null;
      }
    };

    const pages: KnowledgePage[] = [];
    for (
      let start = 0;
      start < mdFiles.length;
      start += LIST_PAGES_READ_CONCURRENCY
    ) {
      const chunk = mdFiles.slice(start, start + LIST_PAGES_READ_CONCURRENCY);
      const contents = await Promise.all(chunk.map(readOne));

      for (const [offset, relPath] of chunk.entries()) {
        const content = contents[offset];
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
      return err(
        appError(
          ErrorCode.enum.PAGE_NOT_FOUND,
          `Could not read ${path}: ${msg}`,
        ),
      );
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
      return err(
        appError(
          ErrorCode.enum.VAULT_NOT_INITIALIZED,
          `git log failed: ${msg}`,
        ),
      );
    }
  }

  private async headSha(): Promise<string | null> {
    try {
      const sha = (await this.git.revparse(["HEAD"])).trim();
      return FULL_SHA.test(sha) ? sha : null;
    } catch {
      return null;
    }
  }

  // Undo only what this call did. Restoring to HEAD could destroy untracked or uncommitted work.
  private async restorePreWriteState(
    relPath: string,
    absPath: string,
    snapshot: Buffer | null,
    hasHead: boolean,
  ): Promise<void> {
    try {
      await this.git.raw(
        hasHead
          ? ["reset", "--quiet", "HEAD", "--", relPath]
          : ["rm", "--cached", "--quiet", "--", relPath],
      );
    } catch {}

    if (snapshot === null) {
      await rm(absPath, { force: true });
    } else {
      await writeFile(absPath, snapshot);
    }
  }

  private async matchesHead(patch: StagedPatch): Promise<boolean> {
    try {
      const atHead = await this.git.show([`HEAD:${patch.targetPath}`]);
      return atHead === patch.proposedContent;
    } catch {
      return false;
    }
  }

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

    if (patch.op === "rename") {
      return err(
        appError(
          ErrorCode.enum.NOT_IMPLEMENTED,
          `Patch op "rename" is not supported by the Git writer`,
        ),
      );
    }

    if (patch.op === "delete") {
      return this.commitDeletion(patch, abs.value);
    }

    const locked = await this.withTimedLock(async () => {
      const headBefore = await this.headSha();
      const snapshot = await this.snapshotWorkingTree(abs.value);

      const conflict = this.baseConflict(patch, snapshot);
      if (conflict !== null) throw conflict;

      await mkdir(dirname(abs.value), { recursive: true });

      try {
        await writeFile(abs.value, patch.proposedContent, "utf-8");
        await this.git.add(patch.targetPath);
        // Per-commit identity and pathspec: never use the machine's git identity or commit
        // unrelated staged files.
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
        // HEAD advancing is the only trustworthy success signal.
        if (!FULL_SHA.test(sha) || sha === headBefore) {
          throw new Error(
            `git commit did not advance HEAD for ${patch.targetPath} ` +
              `(rejected by a hook or by policy)`,
          );
        }
        return sha;
      } catch (e) {
        if (headBefore !== null && (await this.matchesHead(patch))) {
          await this.restorePreWriteState(
            patch.targetPath,
            abs.value,
            snapshot,
            true,
          ).catch(() => undefined);
          // Record the commit that introduced this content, not the current HEAD.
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
          return headBefore;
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
