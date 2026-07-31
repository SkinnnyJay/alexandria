/**
 * Full-stack integration test: vault init → file intake → index rebuild → search.
 *
 * Uses the runtime composition root against a temp directory.
 * No mocks — this exercises the entire wiring path end-to-end.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createContainer } from "@alexandria/runtime";
import {
  initVault,
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  runLibrarian,
  syncIndex,
} from "@alexandria/application";
import {
  SourceDescriptor,
  newPatchId,
  newPageId,
} from "@alexandria/contracts";
import { createDefaultConfig } from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";

function makeConfig(vaultPath: string): AlexandriaConfig {
  return {
    ...createDefaultConfig(vaultPath),
    vault: {
      ...createDefaultConfig(vaultPath).vault,
      authorName: "Test",
      authorEmail: "test@example.com",
    },
    logLevel: "warn",
  };
}

describe("full-stack integration", () => {
  let vaultDir: string;
  let sourceFile: string;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-integ-"));
    sourceFile = join(vaultDir, "notes.txt");
    await writeFile(
      sourceFile,
      "Alexandria is a knowledge platform built on Git-backed Markdown. " +
        "It supports hybrid retrieval, automated curation, and pluggable LLM compilation.",
    );
  });

  afterAll(async () => {
    await rm(vaultDir, { recursive: true });
  });

  it("vault:init creates a valid Git repository", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);
    const result = await initVault(vaultDir, { writer: container.writer });
    expect(result.ok).toBe(true);

    const { existsSync } = await import("node:fs");
    expect(existsSync(join(vaultDir, ".git"))).toBe(true);
  });

  it("intake sources a local file and stages a patch", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);

    const descriptor = SourceDescriptor.parse({
      kind: "file",
      uri: sourceFile,
      trust: "standard",
    });

    const result = await intakeSource(descriptor, {
      intake: container.intake,
      compiler: container.compiler,
      sources: container.sources,
      patches: container.patches,
      approvalMode: config.approvalMode,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.id).toMatch(/^kp_/);
    expect(result.value.state).toMatch(/staged|captured|normalized|analyzed/);
    expect(result.value.targetPath.length).toBeGreaterThan(0);
  });

  it("index:rebuild indexes vault pages", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);

    const now = new Date().toISOString();
    const pageId = newPageId();
    const path = "concepts/alexandria.md";
    const content = [
      "---",
      `id: ${pageId}`,
      "kind: concept",
      "status: draft",
      "title: Alexandria Platform",
      "tags: [knowledge, git]",
      "sourceIds: []",
      "claimIds: []",
      `createdAt: ${now}`,
      `updatedAt: ${now}`,
      `vaultPath: ${path}`,
      "schemaVersion: 1",
      "---",
      "Alexandria is a Git-backed knowledge platform for AI agents.",
    ].join("\n");

    const hash = createHash("sha256").update(content).digest("hex");

    const commitResult = await container.writer.commitPatch({
      id: newPatchId(),
      schemaVersion: 1,
      op: "create",
      state: "validated",
      phase: "wiki",
      targetPath: path,
      proposedContent: content,
      diff: "",
      rationale: "integration seed",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
      stagingPath: `.tmp/${path}`,
      contentHash: hash,
      stagedAt: now,
    });
    expect(commitResult.ok).toBe(true);

    const rebuildResult = await syncIndex({
      vault: container.vault,
      search: container.search,
    });
    expect(rebuildResult.ok).toBe(true);
    if (!rebuildResult.ok) return;
    expect(rebuildResult.value.indexed).toBeGreaterThanOrEqual(1);
  });

  it("search returns results for an indexed query", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);

    const result = await searchKnowledge(
      {
        query: "Alexandria knowledge platform",
        topK: 5,
        vectorWeight: 0.5,
        minScore: 0,
      },
      { search: container.search },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.hits.length).toBeGreaterThanOrEqual(1);
    expect(result.value.hits[0]?.title).toBe("Alexandria Platform");
  });

  it("searchAndAssemble returns a cited context block", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);

    const result = await searchAndAssemble(
      { query: "Git-backed knowledge", topK: 5, vectorWeight: 0.5, minScore: 0 },
      { search: container.search },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.contextText.length).toBeGreaterThan(0);
    expect(result.value.citationFooter).toContain("[1]");
    expect(result.value.chunks.length).toBeGreaterThanOrEqual(1);
  });

  it("librarian:run flags short pages as stubs", async () => {
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);

    const result = await runLibrarian(
      {
        vault: container.vault,
        librarian: container.librarian,
        patches: container.patches,
      },
      { dryRun: true, maxCandidates: 20 },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.candidatesFound).toBeGreaterThanOrEqual(1);
  });
});
