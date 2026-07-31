/**
 * Cross-process exclusive lock for vault writes.
 * Uses O_EXCL create of `.alexandria/vault.lock` with stale recovery.
 *
 * @packageDocumentation
 */
import { open, unlink, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

const LOCK_NAME = "vault.lock";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isStale(lockPath: string, staleMs: number): Promise<boolean> {
  try {
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > staleMs;
  } catch {
    return true;
  }
}

/**
 * Run `fn` while holding an exclusive vault lock file.
 * Throws Error with message `VAULT_LOCK_TIMEOUT` if not acquired in time.
 */
export async function withVaultFileLock<T>(
  vaultPath: string,
  timeoutMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const lockDir = join(vaultPath, ".alexandria");
  await mkdir(lockDir, { recursive: true });
  const lockPath = join(lockDir, LOCK_NAME);
  const staleMs = Math.max(timeoutMs * 2, 60_000);
  const deadline = Date.now() + timeoutMs;
  let held = false;

  while (!held) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(
          `${process.pid}\n${new Date().toISOString()}\n`,
          "utf-8",
        );
      } finally {
        await handle.close();
      }
      held = true;
    } catch (e: unknown) {
      const code =
        e !== null && typeof e === "object" && "code" in e
          ? String((e as { code: unknown }).code)
          : "";
      if (code !== "EEXIST") throw e;

      if (await isStale(lockPath, staleMs)) {
        try {
          await unlink(lockPath);
          continue;
        } catch {
          // raced with another remover
        }
      }

      if (Date.now() >= deadline) {
        let holder = "unknown";
        try {
          holder = (await readFile(lockPath, "utf-8")).trim().split("\n")[0] ?? holder;
        } catch {
          // ignore
        }
        throw new Error(`VAULT_LOCK_TIMEOUT (held by pid ${holder})`);
      }
      await sleep(40);
    }
  }

  try {
    return await fn();
  } finally {
    try {
      await unlink(lockPath);
    } catch {
      // lock already gone
    }
  }
}
