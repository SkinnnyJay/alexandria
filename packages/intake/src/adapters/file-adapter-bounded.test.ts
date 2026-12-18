import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const readFileSpy = vi.hoisted(() => vi.fn());

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  readFileSpy.mockImplementation(actual.readFile);
  return { ...actual, readFile: readFileSpy };
});

const { FileAdapter } = await import("./file-adapter.js");

describe("FileAdapter size limit", () => {
  const directories: string[] = [];

  afterEach(async () => {
    readFileSpy.mockClear();
    await Promise.all(
      directories.splice(0).map((dir) => rm(dir, { recursive: true })),
    );
  });

  it("rejects an oversized file without reading it whole into memory", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-bounded-"));
    directories.push(root);
    const path = join(root, "big.txt");
    await writeFile(path, "x".repeat(10_000));

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      path,
      { maxBytes: 100 },
    );

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error.code).toBe("SOURCE_TOO_LARGE");
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("accepts a file exactly at the limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-bounded-"));
    directories.push(root);
    const path = join(root, "exact.txt");
    await writeFile(path, "abcd");

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      path,
      { maxBytes: 4 },
    );

    expect(result).toMatchObject({ ok: true });
  });
});
