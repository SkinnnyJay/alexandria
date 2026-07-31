import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { ensureVault, mergeRequiredGitignore } from "./ensure-vault.js";
import { GitVaultAdapter } from "./git-vault.js";
import { readFile, writeFile } from "node:fs/promises";
import type { VaultConfig } from "@alexandria/config";
import type { StagedPatch } from "@alexandria/contracts";
import { newPatchId, newPageId } from "@alexandria/domain";

const now = new Date().toISOString();

function makeConfig(path: string): VaultConfig {
  return {
    path,
    authorName: "Test Author",
    authorEmail: "test@example.com",
    branch: "main",
    lockTimeoutSec: 30,
  };
}

function makeContent(id: string, path: string): string {
  return `---
id: ${id}
kind: concept
status: draft
title: Test Page
tags: []
sourceIds: []
claimIds: []
createdAt: ${now}
updatedAt: ${now}
vaultPath: ${path}
schemaVersion: 1
---
This is the test body.`;
}

function makePatch(
  targetPath: string,
  content: string,
): StagedPatch {
  const contentHash = createHash("sha256").update(content).digest("hex");
  return {
    id: newPatchId(),
    schemaVersion: 1,
    op: "create",
    state: "validated",
    phase: "wiki",
    targetPath,
    proposedContent: content,
    diff: "",
    rationale: "test commit",
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    stagingPath: `.tmp/staging/${targetPath}`,
    contentHash,
    stagedAt: now,
  };
}

describe("ensureVault", () => {
  let tmpDir: string;

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "alexandria-test-ensure-"));
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true });
  });

  it("creates repo with .gitignore including .alexandria/", async () => {
    const config = makeConfig(tmpDir);
    const result = await ensureVault(config);
    expect(result.ok).toBe(true);

    const { existsSync } = await import("node:fs");
    expect(existsSync(join(tmpDir, ".git"))).toBe(true);
    expect(existsSync(join(tmpDir, ".gitignore"))).toBe(true);
    const gi = await readFile(join(tmpDir, ".gitignore"), "utf-8");
    expect(gi).toContain(".alexandria/");
    expect(gi).toContain(".tmp/");
  });

  it("is idempotent — safe to call twice", async () => {
    const config = makeConfig(tmpDir);
    const result = await ensureVault(config);
    expect(result.ok).toBe(true);
  });

  it(
    "appends .alexandria/ to an existing incomplete .gitignore",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "alexandria-test-gi-"));
      try {
        const config = makeConfig(dir);
        await ensureVault(config);
        // Simulate older vault missing .alexandria/
        await writeFile(
          join(dir, ".gitignore"),
          ".tmp/\n.logs/\nnode_modules/\n",
          "utf-8",
        );
        const again = await ensureVault(config);
        expect(again.ok).toBe(true);
        const gi = await readFile(join(dir, ".gitignore"), "utf-8");
        expect(gi).toContain(".alexandria/");
      } finally {
        await rm(dir, { recursive: true });
      }
    },
    15_000,
  );
});

describe("mergeRequiredGitignore", () => {
  it("creates defaults when missing", () => {
    const { content, changed } = mergeRequiredGitignore(undefined);
    expect(changed).toBe(true);
    expect(content).toContain(".alexandria/");
  });

  it("no-ops when all entries present", () => {
    const existing = ".tmp/\n.logs/\nnode_modules/\n.alexandria/\n";
    const { changed } = mergeRequiredGitignore(existing);
    expect(changed).toBe(false);
  });
});

describe("GitVaultAdapter", () => {
  let tmpDir: string;
  let adapter: GitVaultAdapter;

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "alexandria-test-vault-"));
    const config = makeConfig(tmpDir);
    await ensureVault(config);
    adapter = new GitVaultAdapter(config);
  });

  afterAll(async () => {
    await rm(tmpDir, { recursive: true });
  });

  it("commitPatch writes file and returns a SHA", async () => {
    const id = newPageId();
    const path = "concepts/hello.md";
    const content = makeContent(id, path);
    const patch = makePatch(path, content);

    const result = await adapter.commitPatch(patch);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commitSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("getPage reads and parses the committed file", async () => {
    const id = newPageId();
    const path = "concepts/getpage.md" as Parameters<typeof adapter.getPage>[0];
    const content = makeContent(id, path);
    const patch = makePatch(path, content);

    const committed = await adapter.commitPatch(patch);
    expect(committed.ok).toBe(true);

    const page = await adapter.getPage(path);
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.value.title).toBe("Test Page");
    expect(page.value.kind).toBe("concept");
  });

  it("pageExists returns true for committed file, false for missing", async () => {
    const id = newPageId();
    const path = "concepts/exists.md" as Parameters<typeof adapter.pageExists>[0];
    const content = makeContent(id, path);
    await adapter.commitPatch(makePatch(path, content));

    expect(await adapter.pageExists(path)).toBe(true);
    expect(
      await adapter.pageExists("concepts/missing.md" as Parameters<typeof adapter.pageExists>[0]),
    ).toBe(false);
  });

  it("getHeadSha returns a 40-char hex SHA", async () => {
    const result = await adapter.getHeadSha();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatch(/^[0-9a-f]{40}$/);
  });

  it("listPages returns committed pages", async () => {
    const pages = await adapter.listPages();
    expect(pages.ok).toBe(true);
    if (!pages.ok) return;
    expect(pages.value.length).toBeGreaterThanOrEqual(1);
  });

  it("mutex serializes concurrent writes", { timeout: 30_000 }, async () => {
    const patches = Array.from({ length: 3 }, (_, i) => {
      const id = newPageId();
      const path = `concepts/concurrent-${i}.md`;
      const content = makeContent(id, path);
      return makePatch(path, content);
    });

    const results = await Promise.all(patches.map((p) => adapter.commitPatch(p)));
    for (const r of results) {
      expect(r.ok).toBe(true);
    }
    const shas = results.map((r) => (r.ok ? r.value.commitSha : ""));
    const unique = new Set(shas);
    expect(unique.size).toBe(3);
  });
});
