import { describe, it, expect } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withVaultFileLock } from "./vault-lock.js";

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
