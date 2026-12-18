import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileAdapter } from "./file-adapter.js";

describe("FileAdapter deny-list", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((dir) => rm(dir, { recursive: true })),
    );
  });

  async function makeRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "alex-deny-"));
    directories.push(root);
    return root;
  }

  it.each([".env", ".env.local", ".git/config", ".alexandria/x.json", ".ssh/id"])(
    "refuses %s inside an allowed root",
    async (rel) => {
      const root = await makeRoot();
      const path = join(root, rel);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, "SECRET=1");
      const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
        path,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toMatch(/not allowed/);
    },
  );

  it("still reads ordinary files", async () => {
    const root = await makeRoot();
    await writeFile(join(root, "notes.md"), "hello");
    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      join(root, "notes.md"),
    );
    expect(result.ok).toBe(true);
  });

  it("refuses a FIFO instead of hanging", async () => {
    const root = await makeRoot();
    const fifo = join(root, "pipe");
    execFileSync("mkfifo", [fifo]);
    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      fifo,
    );
    expect(result.ok).toBe(false);
  }, 3000);
});
