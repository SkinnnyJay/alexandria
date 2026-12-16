/**
 * Cross-process exclusive lock for vault writes.
 * Uses O_EXCL create of `.alexandria/vault.lock` with stale recovery.
 *
 * @packageDocumentation
 */
import { open, unlink, mkdir, readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ENCODING } from "./encoding.js";

const LOCK_NAME = "vault.lock";
const POLL_MS = 40;
const STALE_TIMEOUT_MULTIPLIER = 2;
const MIN_STALE_MS = 60_000;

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
const LOCK = {
  fresh: "fresh",
  stale: "stale",
  vanished: "vanished",
} as const;
type LockState = (typeof LOCK)[keyof typeof LOCK];

async function inspectLock(
  lockPath: string,
  staleMs: number,
): Promise<LockState> {
  try {
    const info = await stat(lockPath);
    return Date.now() - info.mtimeMs > staleMs ? LOCK.stale : LOCK.fresh;
  } catch (e) {
    if (errorCode(e) === "ENOENT") return LOCK.vanished;
    // Unreadable: assume a live holder, never steal.
    return LOCK.fresh;
  }
}

async function timeoutError(lockPath: string): Promise<Error> {
  let holder = "unknown";
  try {
    holder =
      (await readFile(lockPath, ENCODING)).trim().split("\n")[0] ?? holder;
  } catch {
    // ignore
  }
  return new Error(`VAULT_LOCK_TIMEOUT (held by pid ${holder})`);
}

/** Returns false when somebody else holds the lock. */
async function tryCreate(lockPath: string, token: string): Promise<boolean> {
  try {
    const handle = await open(lockPath, "wx");
    try {
      await handle.writeFile(formatLockFile(token), ENCODING);
    } finally {
      await handle.close();
    }
    return true;
  } catch (e: unknown) {
    if (errorCode(e) !== "EEXIST") throw e;
    return false;
  }
}

/** Returns true when the caller should retry without waiting. */
async function reclaim(lockPath: string, staleMs: number): Promise<boolean> {
  const state = await inspectLock(lockPath, staleMs);
  if (state === LOCK.vanished) return true;
  if (state === LOCK.fresh) return false;
  try {
    await unlink(lockPath);
    return true;
  } catch {
    return false;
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
    if (Date.now() >= deadline) throw await timeoutError(lockPath);
    if (await tryCreate(lockPath, token)) return token;
    if (await reclaim(lockPath, staleMs)) continue;
    await sleep(POLL_MS);
  }
}

// Only release a lock we still own. This narrows, but does not close, the race with a
// stale-lock reclaim.
async function release(lockPath: string, token: string): Promise<void> {
  let contents: string;
  try {
    contents = await readFile(lockPath, ENCODING);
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
  const staleMs = Math.max(timeoutMs * STALE_TIMEOUT_MULTIPLIER, MIN_STALE_MS);

  const token = await acquire(lockPath, timeoutMs, staleMs);
  try {
    return await fn();
  } finally {
    await release(lockPath, token);
  }
}
