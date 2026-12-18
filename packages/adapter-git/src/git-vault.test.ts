import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { ensureVault, mergeRequiredGitignore } from "./ensure-vault.js";
import { GitVaultAdapter } from "./git-vault.js";
import { readFile, writeFile, chmod, mkdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { VaultConfig } from "@alexandria/config";
import type { StagedPatch } from "@alexandria/contracts";
import { newPatchId, newPageId } from "@alexandria/domain";
import { simpleGit } from "simple-git";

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

function makePatch(targetPath: string, content: string): StagedPatch {
  return {
    id: newPatchId(),
    schemaVersion: 1,
    op: "create",
    state: "approved",
    phase: "wiki",
    targetPath,
    proposedContent: content,
    rationale: "test commit",
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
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

  it("creates and selects the configured branch", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alexandria-test-branch-"));
    try {
      const config = { ...makeConfig(dir), branch: "alexandria" };
      expect((await ensureVault(config)).ok).toBe(true);

      expect(
        (await simpleGit(dir).revparse(["--abbrev-ref", "HEAD"])).trim(),
      ).toBe("alexandria");
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("appends .alexandria/ to an existing incomplete .gitignore", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alexandria-test-gi-"));
    try {
      const config = makeConfig(dir);
      await ensureVault(config);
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
  }, 15_000);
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

  it("rejects a glob target instead of deleting every match", async () => {
    for (const name of ["glob-a.md", "glob-b.md"]) {
      const path = `glob/${name}`;
      await adapter.commitPatch(
        makePatch(path, makeContent(newPageId(), path)),
      );
    }
    const del = { ...makePatch("glob/*.md", ""), op: "delete" as const };
    const result = await adapter.commitPatch(del);
    expect(result.ok).toBe(false);
    expect(await readFile(join(tmpDir, "glob/glob-a.md"), "utf8")).toContain(
      "Test Page",
    );
  });

  it("rejects an option-looking target instead of passing it to git add", async () => {
    const result = await adapter.commitPatch(makePatch("-u", "x\n"));
    expect(result.ok).toBe(false);
  });

  it("rejects a patch that targets repository state", async () => {
    const result = await adapter.commitPatch(
      makePatch(".git/config", "[core]\n"),
    );
    expect(result.ok).toBe(false);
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
    const path = "concepts/exists.md" as Parameters<
      typeof adapter.pageExists
    >[0];
    const content = makeContent(id, path);
    await adapter.commitPatch(makePatch(path, content));

    expect(await adapter.pageExists(path)).toBe(true);
    expect(
      await adapter.pageExists(
        "concepts/missing.md" as Parameters<typeof adapter.pageExists>[0],
      ),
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

    const results = await Promise.all(
      patches.map((p) => adapter.commitPatch(p)),
    );
    for (const r of results) {
      expect(r.ok).toBe(true);
    }
    const shas = results.map((r) => (r.ok ? r.value.commitSha : ""));
    const unique = new Set(shas);
    expect(unique.size).toBe(3);
  });
});

describe("GitVaultAdapter commit atomicity", () => {
  let tmpDir: string;
  let adapter: GitVaultAdapter;
  let git: ReturnType<typeof simpleGit>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "alexandria-test-atomic-"));
    const config = makeConfig(tmpDir);
    await ensureVault(config);
    adapter = new GitVaultAdapter(config);
    git = simpleGit(tmpDir);
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function installRejectingHook(): Promise<void> {
    const hook = join(tmpDir, ".git", "hooks", "pre-commit");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", "utf-8");
    await chmod(hook, 0o755);
  }

  it("returns a sha that matches HEAD on success", async () => {
    const path = "concepts/atomic-ok.md";
    const result = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(result.value.commitSha).toBe((await git.revparse(["HEAD"])).trim());
  });

  it("commits under the configured identity, not the repository's", async () => {
    const foreign = await mkdtemp(join(tmpdir(), "alexandria-test-foreign-"));
    try {
      const g = simpleGit(foreign);
      await g.init();
      await g.addConfig("user.name", "Someone Else");
      await g.addConfig("user.email", "someone@else.test");
      await writeFile(join(foreign, "seed.txt"), "seed\n", "utf-8");
      await g.add("seed.txt");
      await g.commit("seed");

      const foreignAdapter = new GitVaultAdapter(makeConfig(foreign));
      const path = "concepts/identity.md";
      const r = await foreignAdapter.commitPatch(
        makePatch(path, makeContent(newPageId(), path)),
      );

      expect(r.ok).toBe(true);
      const author = (await g.raw(["log", "-1", "--format=%an <%ae>"])).trim();
      expect(author).toBe("Test Author <test@example.com>");
      expect((await g.getConfig("user.name")).value).toBe("Someone Else");
    } finally {
      await rm(foreign, { recursive: true, force: true });
    }
  });

  it("honours a git config selected through GIT_CONFIG_GLOBAL", async () => {
    const hooks = join(tmpDir, ".alexandria", "operator-hooks");
    await mkdir(hooks, { recursive: true });
    const hook = join(hooks, "pre-commit");
    await writeFile(hook, "#!/bin/sh\nexit 1\n", "utf-8");
    await chmod(hook, 0o755);
    const operatorConfig = join(tmpDir, ".alexandria", "operator.gitconfig");
    await writeFile(
      operatorConfig,
      `[core]\n\thooksPath = ${hooks}\n`,
      "utf-8",
    );

    vi.stubEnv("GIT_CONFIG_GLOBAL", operatorConfig);
    try {
      const path = "concepts/operator-config.md";
      const result = await new GitVaultAdapter(makeConfig(tmpDir)).commitPatch(
        makePatch(path, makeContent(newPageId(), path)),
      );
      expect(result.ok).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("treats re-committing identical content as a no-op, not a hook veto", async () => {
    const path = "concepts/idempotent.md";
    const content = makeContent(newPageId(), path);

    const first = await adapter.commitPatch(makePatch(path, content));
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await adapter.commitPatch(makePatch(path, content));
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.commitSha).toBe(first.value.commitSha);
    expect(await git.raw(["status", "--porcelain"])).toBe("");
  });

  it("preserves an untracked file the failed commit overwrote", async () => {
    const path = "concepts/untracked-bystander.md";
    const abs = join(tmpDir, path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, "PRE-EXISTING UNTRACKED CONTENT\n", "utf-8");

    await installRejectingHook();
    const result = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );

    expect(result.ok).toBe(false);
    await expect(readFile(abs, "utf-8")).resolves.toBe(
      "PRE-EXISTING UNTRACKED CONTENT\n",
    );
    expect(await git.raw(["ls-files", "--", path])).toBe("");
  });

  it("preserves an uncommitted local edit the failed commit overwrote", async () => {
    const path = "concepts/locally-edited.md";
    const abs = join(tmpDir, path);

    const committed = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );
    expect(committed.ok).toBe(true);

    await writeFile(abs, "LOCAL UNCOMMITTED EDIT\n", "utf-8");

    await installRejectingHook();
    const result = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );

    expect(result.ok).toBe(false);
    await expect(readFile(abs, "utf-8")).resolves.toBe(
      "LOCAL UNCOMMITTED EDIT\n",
    );
  });

  it("leaves no trace of a create whose commit was rejected", async () => {
    await installRejectingHook();

    const path = "concepts/rejected-create.md";
    const typedPath = path as Parameters<typeof adapter.pageExists>[0];
    const headBefore = (await git.revparse(["HEAD"])).trim();

    const result = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VAULT_COMMIT_CONFLICT");

    expect(await adapter.pageExists(typedPath)).toBe(false);
    const pages = await adapter.listPages();
    expect(pages.ok).toBe(true);
    if (!pages.ok) return;
    expect(pages.value.map((p) => p.vaultPath)).not.toContain(path);
    expect((await git.raw(["status", "--porcelain"])).trim()).toBe("");
    expect((await git.revparse(["HEAD"])).trim()).toBe(headBefore);
  });

  it("restores the HEAD content of an update whose commit was rejected", async () => {
    const path = "concepts/rejected-update.md";
    const typedPath = path as Parameters<typeof adapter.getPage>[0];
    const committed = makeContent(newPageId(), path);
    expect((await adapter.commitPatch(makePatch(path, committed))).ok).toBe(
      true,
    );
    const headBefore = (await git.revparse(["HEAD"])).trim();

    await installRejectingHook();
    const result = await adapter.commitPatch({
      ...makePatch(path, committed.replace("This is the test body.", "EDITED")),
      op: "update",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VAULT_COMMIT_CONFLICT");

    expect(await adapter.pageExists(typedPath)).toBe(true);
    expect(await readFile(join(tmpDir, path), "utf-8")).toBe(committed);
    expect((await git.raw(["status", "--porcelain"])).trim()).toBe("");
    expect((await git.revparse(["HEAD"])).trim()).toBe(headBefore);
  });
  it("delete removes the page from Git instead of creating it", async () => {
    const path = "concepts/doomed.md";
    const created = await adapter.commitPatch(
      makePatch(path, makeContent(newPageId(), path)),
    );
    expect(created.ok).toBe(true);

    const removal = await adapter.commitPatch({
      ...makePatch(path, "irrelevant"),
      op: "delete",
    });
    expect(removal.ok).toBe(true);
    if (!removal.ok) return;
    expect(removal.value.commitSha).toMatch(/^[0-9a-f]{40}$/);

    await expect(readFile(join(tmpDir, path), "utf-8")).rejects.toThrow();
    const tracked = await git.raw(["ls-files", "--", path]);
    expect(tracked.trim()).toBe("");
  });

  it("delete of a path that is already gone is a no-op, not an error", async () => {
    const before = (await git.revparse(["HEAD"])).trim();
    const removal = await adapter.commitPatch({
      ...makePatch("concepts/never-existed.md", "irrelevant"),
      op: "delete",
    });
    expect(removal.ok).toBe(true);
    if (!removal.ok) return;
    expect(removal.value.commitSha).toBe(before);
  });

  it("refuses rename rather than writing the new path and orphaning the old", async () => {
    const result = await adapter.commitPatch({
      ...makePatch("concepts/moved.md", "content"),
      op: "rename",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("NOT_IMPLEMENTED");
  });
});

describe("ensureVault on an existing repository", () => {
  it("does not sweep the operator's staged files into its own commit", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alexandria-existing-"));
    try {
      const g = simpleGit(dir);
      await g.init();
      await g.addConfig("user.name", "Someone Else");
      await g.addConfig("user.email", "someone@else.test");
      await writeFile(join(dir, ".gitignore"), "node_modules\n", "utf-8");
      await writeFile(join(dir, "seed.md"), "seed\n", "utf-8");
      await g.add([".gitignore", "seed.md"]);
      await g.commit("initial");

      await writeFile(join(dir, "wip.md"), "work in progress\n", "utf-8");
      await g.add("wip.md");

      const result = await ensureVault(makeConfig(dir));
      expect(result.ok).toBe(true);

      const touched = (
        await g.raw(["show", "--name-only", "--format=", "HEAD"])
      )
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      expect(touched).toEqual([".gitignore"]);

      const staged = await g.raw(["diff", "--cached", "--name-only"]);
      expect(staged.trim()).toBe("wip.md");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("commits under the configured identity, not the repository's", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alexandria-existing-"));
    try {
      const g = simpleGit(dir);
      await g.init();
      await g.addConfig("user.name", "Someone Else");
      await g.addConfig("user.email", "someone@else.test");
      await writeFile(join(dir, ".gitignore"), "node_modules\n", "utf-8");
      await g.add(".gitignore");
      await g.commit("initial");

      await ensureVault(makeConfig(dir));

      const author = (await g.raw(["log", "-1", "--format=%an <%ae>"])).trim();
      expect(author).toBe("Test Author <test@example.com>");
      const configured = (await g.raw(["config", "user.name"])).trim();
      expect(configured).toBe("Someone Else");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("GitVaultAdapter optimistic concurrency", () => {
  let tmpDir: string;
  let adapter: GitVaultAdapter;
  let git: ReturnType<typeof simpleGit>;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "alexandria-test-occ-"));
    const config = makeConfig(tmpDir);
    await ensureVault(config);
    adapter = new GitVaultAdapter(config);
    git = simpleGit(tmpDir);
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function seed(path: string, content: string): Promise<string> {
    await mkdir(join(tmpDir, dirname(path)), { recursive: true });
    await writeFile(join(tmpDir, path), content, "utf-8");
    await git.add(path);
    await git.raw([
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@test",
      "commit",
      "-qm",
      `seed ${path}`,
      "--",
      path,
    ]);
    return createHash("sha256").update(content, "utf-8").digest("hex");
  }

  it("refuses an update whose base no longer matches the file", async () => {
    const path = "concepts/contended.md";
    const base = await seed(path, makeContent(newPageId(), path));

    await writeFile(join(tmpDir, path), "someone else wrote this\n", "utf-8");

    const result = await adapter.commitPatch({
      ...makePatch(path, "my rewrite"),
      op: "update",
      baseContentHash: base,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PATCH_CONFLICT");
    expect(await readFile(join(tmpDir, path), "utf-8")).toBe(
      "someone else wrote this\n",
    );
  });

  it("commits when the base still matches", async () => {
    const path = "concepts/stable.md";
    const base = await seed(path, makeContent(newPageId(), path));

    const result = await adapter.commitPatch({
      ...makePatch(path, `${makeContent(newPageId(), path)}\nextra\n`),
      op: "update",
      baseContentHash: base,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.commitSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it("refuses when the target was deleted out from under the patch", async () => {
    const path = "concepts/gone.md";
    const base = await seed(path, makeContent(newPageId(), path));
    await rm(join(tmpDir, path));

    const result = await adapter.commitPatch({
      ...makePatch(path, "content"),
      op: "update",
      baseContentHash: base,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PATCH_CONFLICT");
  });

  it("lets a patch with no recorded base through", async () => {
    const path = "concepts/unguarded.md";
    await seed(path, makeContent(newPageId(), path));

    const result = await adapter.commitPatch({
      ...makePatch(path, `${makeContent(newPageId(), path)}\nnew\n`),
      op: "update",
    });
    expect(result.ok).toBe(true);
  });

  it("serializes concurrent commits so only the first base holds", async () => {
    const path = "concepts/race.md";
    const base = await seed(path, makeContent(newPageId(), path));

    const [first, second] = await Promise.all([
      adapter.commitPatch({
        ...makePatch(path, `${makeContent(newPageId(), path)}\nfirst\n`),
        op: "update",
        baseContentHash: base,
      }),
      adapter.commitPatch({
        ...makePatch(path, `${makeContent(newPageId(), path)}\nsecond\n`),
        op: "update",
        baseContentHash: base,
      }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    const loser = outcomes.find((r) => !r.ok);
    expect(loser).toBeDefined();
    if (loser === undefined || loser.ok) return;
    expect(loser.error.code).toBe("PATCH_CONFLICT");
    expect((await git.raw(["status", "--porcelain"])).trim()).toBe("");
  });
});
