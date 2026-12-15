/**
 * Cross-process exclusive lock for vault writes.
 * Uses O_EXCL create of `.alexandria/vault.lock` with stale recovery.
 *
 * @packageDocumentation
 */
import { open, unlink, mkdir, readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const LOCK_NAME = "vault.lock";
const POLL_MS = 40;

function formatLockFile(token: string): string {
  return `${process.pid}\n${new Date().toISOString()}\n${token}\n`;
}

function readToken(contents: string): string {
  return contents.split("\n")[2]?.trim() ?? "";
}

function errorCode(e: unknown): string {
  return e !== null && typeof e === "object" && "code" in e
    ? String((e as { code: unknown }).code)
    : "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// "vanished" (retry now) is distinct from "stale" (reclaim) and "fresh" (wait).
type LockState = "fresh" | "stale" | "vanished";

async function inspectLock(
  lockPath: string,
  staleMs: number,
): Promise<LockState> {
  try {
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > staleMs ? "stale" : "fresh";
  } catch (e) {
    if (errorCode(e) === "ENOENT") return "vanished";
    // Unreadable: assume a live holder, never steal.
    return "fresh";
  }
}

async function acquire(
  lockPath: string,
  timeoutMs: number,
  staleMs: number,
): Promise<string> {
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    // Deadline first, so no branch below can loop past it.
    if (Date.now() >= deadline) {
      let holder = "unknown";
      try {
        holder =
          (await readFile(lockPath, "utf-8")).trim().split("\n")[0] ?? holder;
      } catch {
        // ignore
      }
      throw new Error(`VAULT_LOCK_TIMEOUT (held by pid ${holder})`);
    }

    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(formatLockFile(token), "utf-8");
      } finally {
        await handle.close();
      }
      return token;
    } catch (e: unknown) {
      if (errorCode(e) !== "EEXIST") throw e;
    }

    const state = await inspectLock(lockPath, staleMs);
    if (state === "vanished") continue;
    if (state === "stale") {
      try {
        await unlink(lockPath);
        continue;
      } catch {}
    }
    await sleep(POLL_MS);
  }
}

// Only release a lock we still own. This narrows, but does not close, the race with a
// stale-lock reclaim.
async function release(lockPath: string, token: string): Promise<void> {
  let contents: string;
  try {
    contents = await readFile(lockPath, "utf-8");
  } catch {
    return; // Already gone.
  }
  if (readToken(contents) !== token) return; // Stolen: belongs to someone else.
  try {
    await unlink(lockPath);
  } catch {
    // Removed between the read and here.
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

  const token = await acquire(lockPath, timeoutMs, staleMs);
  try {
    return await fn();
  } finally {
    await release(lockPath, token);
  }
}
