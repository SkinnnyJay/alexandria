import { describe, it, expect } from "vitest";
import {
  mkdtemp,
  rm,
  mkdir,
  readFile,
  writeFile,
  utimes,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withVaultFileLock } from "./vault-lock.js";

/** Create a lock file old enough to be considered abandoned. */
async function writeStaleLock(dir: string): Promise<string> {
  const lockPath = join(dir, ".alexandria", "vault.lock");
  await mkdir(join(dir, ".alexandria"), { recursive: true });
  await writeFile(lockPath, "4242\n2020-01-01T00:00:00.000Z\nold\n", "utf-8");
  const old = new Date(Date.now() - 10 * 60_000);
  await utimes(lockPath, old, old);
  return lockPath;
}

describe("withVaultFileLock", () => {
  it("serializes overlapping critical sections", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-"));
    try {
      const order: number[] = [];
      const a = withVaultFileLock(dir, 5_000, async () => {
        order.push(1);
        await new Promise((r) => setTimeout(r, 80));
        order.push(2);
        return "a";
      });
      // Start slightly later so A holds the lock first
      await new Promise((r) => setTimeout(r, 10));
      const b = withVaultFileLock(dir, 5_000, async () => {
        order.push(3);
        return "b";
      });

      const [ra, rb] = await Promise.all([a, b]);
      expect(ra).toBe("a");
      expect(rb).toBe("b");
      expect(order).toEqual([1, 2, 3]);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("reclaims a backdated lock file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-stale-"));
    try {
      const lockPath = await writeStaleLock(dir);

      const result = await withVaultFileLock(dir, 1_000, async () => "taken");
      expect(result).toBe("taken");
      // Reclaimed, then released by its new owner.
      await expect(stat(lockPath)).rejects.toThrow(/ENOENT/);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("does not delete a successor's lock file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-steal-"));
    try {
      const lockPath = join(dir, ".alexandria", "vault.lock");

      await withVaultFileLock(dir, 5_000, async () => {
        // Simulate another process declaring us stale and taking over.
        await writeFile(
          lockPath,
          "4242\n2020-01-01T00:00:00.000Z\nsuccessor-token\n",
          "utf-8",
        );
      });

      // Release must be a no-op: the file now belongs to the successor.
      expect(await readFile(lockPath, "utf-8")).toContain("successor-token");
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("honours the deadline while the stale branch keeps firing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-spin-"));
    try {
      // A directory at the lock path is permanently stale and permanently
      // un-unlinkable, so the reclaim branch fires on every iteration.
      const lockDir = join(dir, ".alexandria", "vault.lock");
      await mkdir(lockDir, { recursive: true });
      const old = new Date(Date.now() - 10 * 60_000);
      await utimes(lockDir, old, old);

      const started = Date.now();
      await expect(
        withVaultFileLock(dir, 200, async () => "never"),
      ).rejects.toThrow(/VAULT_LOCK_TIMEOUT/);
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("does not reclaim a stale lock once the budget is spent", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-budget-"));
    try {
      const lockPath = await writeStaleLock(dir);

      // The reclaim path must sit behind the deadline check, not in front of it.
      await expect(
        withVaultFileLock(dir, 0, async () => "never"),
      ).rejects.toThrow(/VAULT_LOCK_TIMEOUT/);
      expect(await readFile(lockPath, "utf-8")).toContain("old");
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("times out when lock is held past deadline", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-lock-to-"));
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => {
        release = r;
      });

      const holder = withVaultFileLock(dir, 10_000, async () => {
        await held;
        return "held";
      });

      await new Promise((r) => setTimeout(r, 20));
      await expect(
        withVaultFileLock(dir, 100, async () => "never"),
      ).rejects.toThrow(/VAULT_LOCK_TIMEOUT/);

      release();
      await holder;
    } finally {
      await rm(dir, { recursive: true });
    }
  });
});
