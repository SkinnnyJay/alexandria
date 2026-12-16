/**
 * Git-backed implementation of KnowledgeVaultPort and KnowledgeWriterPort.
 * Uses simple-git for all Git operations, async-mutex for write serialization.
 *
 * @packageDocumentation
 */
import { readFile } from "node:fs/promises";
import type {
  KnowledgeVaultPort,
  KnowledgeWriterPort,
} from "@alexandria/application";
import type { VaultConfig } from "@alexandria/config";
import type { KnowledgePage, StagedPatch } from "@alexandria/contracts";
import type { VaultPath } from "@alexandria/domain";
import { DEFAULT_LOCK_TIMEOUT_SEC } from "@alexandria/domain";
import type { AppError, Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import { resolveContainedPath } from "@alexandria/vault";
import type { MutexInterface } from "async-mutex";
import { E_TIMEOUT, Mutex, withTimeout } from "async-mutex";
import type { SimpleGit } from "simple-git";
import { commitRemoval } from "./commit-delete.js";
import type { CommitTarget } from "./commit-write.js";
import { commitContent } from "./commit-write.js";
import { ENCODING } from "./encoding.js";
import { ensureVault } from "./ensure-vault.js";
import type { PageFilter } from "./list-pages.js";
import { listTrackedPages } from "./list-pages.js";
import { errorMessage } from "./messages.js";
import { openGit } from "./open-git.js";
import { readPage, readRawPage } from "./read-page.js";
import { withVaultFileLock } from "./vault-lock.js";

const MS_PER_SECOND = 1_000;

function isAppError(e: unknown): e is AppError {
  return (
    typeof e === "object" &&
    e !== null &&
    typeof (e as AppError).code === "string" &&
    typeof (e as AppError).message === "string"
  );
}

function isLockTimeout(e: unknown): boolean {
  return (
    e === E_TIMEOUT ||
    (e instanceof Error &&
      e.message.startsWith(ErrorCode.enum.VAULT_LOCK_TIMEOUT))
  );
}

export class GitVaultAdapter
  implements KnowledgeVaultPort, KnowledgeWriterPort
{
  private readonly git: SimpleGit;
  private readonly mutex: MutexInterface;
  private readonly lockTimeoutMs: number;

  constructor(private readonly config: VaultConfig) {
    this.git = openGit(config.path);
    this.lockTimeoutMs =
      (config.lockTimeoutSec ?? DEFAULT_LOCK_TIMEOUT_SEC) * MS_PER_SECOND;
    this.mutex = withTimeout(
      new Mutex(),
      this.lockTimeoutMs,
      new Error(ErrorCode.enum.VAULT_LOCK_TIMEOUT),
    );
  }

  private readonly resolvePath = (path: string): Result<string> =>
    resolveContainedPath(this.config.path, path);

  private async withTimedLock<T>(fn: () => Promise<T>): Promise<Result<T>> {
    try {
      const result = await this.mutex.runExclusive(() =>
        withVaultFileLock(this.config.path, this.lockTimeoutMs, fn),
      );
      return ok(result);
    } catch (e) {
      if (isLockTimeout(e)) {
        return err(
          appError(
            ErrorCode.enum.VAULT_LOCK_TIMEOUT,
            `Vault lock not acquired within ${this.config.lockTimeoutSec}s`,
          ),
        );
      }
      if (isAppError(e)) return err(e);
      return err(
        appError(ErrorCode.enum.VAULT_COMMIT_CONFLICT, errorMessage(e)),
      );
    }
  }

  getPage(path: VaultPath): Promise<Result<KnowledgePage>> {
    return readPage(this.resolvePath, path);
  }

  listPages(filter?: PageFilter): Promise<Result<KnowledgePage[]>> {
    return listTrackedPages(this.git, this.resolvePath, filter);
  }

  async pageExists(path: VaultPath): Promise<boolean> {
    const abs = this.resolvePath(path);
    if (!abs.ok) return false;
    return readFile(abs.value, ENCODING)
      .then(() => true)
      .catch(() => false);
  }

  getRawPage(path: VaultPath): Promise<Result<string | undefined>> {
    return readRawPage(this.resolvePath, path);
  }

  async getHeadSha(): Promise<Result<string>> {
    try {
      const logResult = await this.git.log({ maxCount: 1 });
      if (logResult.latest === null) {
        return ok("");
      }
      return ok(logResult.latest.hash);
    } catch (e) {
      return err(
        appError(
          ErrorCode.enum.VAULT_NOT_INITIALIZED,
          `git log failed: ${errorMessage(e)}`,
        ),
      );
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

    const target: CommitTarget = {
      git: this.git,
      identity: this.config,
      patch,
      absPath: abs.value,
    };
    const commit = patch.op === "delete" ? commitRemoval : commitContent;
    const locked = await this.withTimedLock(() => commit(target));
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
