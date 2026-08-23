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

/** `pid\ntimestamp\ntoken` — line 0 stays the pid for the timeout message. */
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

/**
 * "vanished" (retry immediately) is deliberately distinct from "stale"
 * (reclaim) and "fresh" (wait): a lock that is simply gone must not be routed
 * through the reclaim-and-sleep path.
 */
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
    // Unreadable for some other reason: assume a live holder, never steal.
    return "fresh";
  }
}

/** Acquire the lock file, returning the owner token to present on release. */
async function acquire(
  lockPath: string,
  timeoutMs: number,
  staleMs: number,
): Promise<string> {
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    // Checked first so no branch below — the stale reclaim in particular — can
    // loop past the caller's budget.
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
      } catch {
        // Raced with another remover, or not removable: back off as if the
        // holder were live. The deadline check at the top of the loop bounds
        // the retries either way.
      }
    }
    await sleep(POLL_MS);
  }
}

/**
 * Release the lock only if we still own it.
 *
 * A critical section that outlives `staleMs` can be declared stale and
 * reclaimed by another process; deleting the lock unconditionally would then
 * evict the *successor* and put two writers in the critical section. Reading
 * the token back before unlinking narrows that race but does not close it —
 * the reclaim can still land between the read and the unlink. Closing it needs
 * an atomic compare-and-delete (`flock` / `proper-lockfile`), which is out of
 * scope here.
 */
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
