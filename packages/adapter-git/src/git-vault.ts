/**
 * Git-backed implementation of KnowledgeVaultPort and KnowledgeWriterPort.
 * Uses simple-git for all Git operations, async-mutex for write serialization.
 *
 * @packageDocumentation
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";
import { Mutex, withTimeout, E_TIMEOUT } from "async-mutex";
import type { MutexInterface } from "async-mutex";
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { VaultPath, PageKind } from "@alexandria/domain";
import { DEFAULT_LOCK_TIMEOUT_SEC } from "@alexandria/domain";
import type { KnowledgePage, StagedPatch } from "@alexandria/contracts";
import type {
  KnowledgeVaultPort,
  KnowledgeWriterPort,
} from "@alexandria/application";
import { parseFrontmatter, buildPage, resolveContainedPath } from "@alexandria/vault";
import type { VaultConfig } from "@alexandria/config";
import { createLogger } from "@alexandria/observability";
import { ensureVault } from "./ensure-vault.js";
import { withVaultFileLock } from "./vault-lock.js";

const log = createLogger("adapter-git");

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
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("VAULT_COMMIT_CONFLICT", msg));
    }
  }

  async getPage(path: VaultPath): Promise<Result<KnowledgePage>> {
    const abs = this.resolvePath(path);
    if (!abs.ok) return abs;

    let content: string;
    try {
      content = await readFile(abs.value, "utf-8");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("PAGE_NOT_FOUND", `Page not found at ${path}: ${msg}`));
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
      return err(appError("VAULT_NOT_INITIALIZED", `git ls-files failed: ${msg}`));
    }

    const mdFiles = lsOutput
      .split("\n")
      .map((f) => f.trim())
      .filter((f) => f.endsWith(".md") && f.length > 0);

    const pages: KnowledgePage[] = [];
    for (const relPath of mdFiles) {
      const abs = this.resolvePath(relPath);
      if (!abs.ok) {
        log.warn({ relPath, error: abs.error.message }, "Skipping unsafe path");
        continue;
      }

      let content: string;
      try {
        content = await readFile(abs.value, "utf-8");
      } catch {
        log.warn({ relPath }, "Skipping unreadable file");
        continue;
      }

      const parsed = parseFrontmatter(content);
      if (!parsed.ok) {
        log.warn({ relPath, error: parsed.error.message }, "Skipping unparseable file");
        continue;
      }

      const page = buildPage(parsed.value.frontmatter, parsed.value.body);
      if (!page.ok) {
        log.warn({ relPath, error: page.error.message }, "Skipping invalid page");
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

  async commitPatch(
    patch: StagedPatch,
  ): Promise<Result<{ commitSha: string }>> {
    const abs = this.resolvePath(patch.targetPath);
    if (!abs.ok) return abs;

    const locked = await this.withTimedLock(async () => {
      await mkdir(dirname(abs.value), { recursive: true });
      await writeFile(abs.value, patch.proposedContent, "utf-8");

      await this.git.add(patch.targetPath);
      await this.git.commit(`[${patch.phase}] patch: ${patch.rationale}`);

      const logResult = await this.git.log({ maxCount: 1 });
      return logResult.latest?.hash ?? "";
    });

    if (!locked.ok) return locked;
    return ok({ commitSha: locked.value });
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
