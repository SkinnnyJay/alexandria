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
import { createContainer } from "@alexandria/runtime";
import {
  initVault,
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  runLibrarian,
  syncIndex,
  approveAndCommit,
  answerQuestion,
} from "@alexandria/application";
import {
  SourceDescriptor,
  newPatchId,
  newPageId,
  type PatchId,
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
  let stagedPatchId: PatchId | undefined;
  const containers: Awaited<ReturnType<typeof createContainer>>[] = [];

  async function createTestContainer() {
    const container = await createContainer(makeConfig(vaultDir));
    containers.push(container);
    return container;
  }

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
    await Promise.all(containers.map((container) => container.close()));
    await rm(vaultDir, { recursive: true });
  });

  it("vault:init creates a valid Git repository", async () => {
    const container = await createTestContainer();
    const result = await initVault(vaultDir, { writer: container.writer });
    expect(result.ok).toBe(true);

    const { existsSync } = await import("node:fs");
    expect(existsSync(join(vaultDir, ".git"))).toBe(true);
  });

  it("intake sources a local file and stages a patch", async () => {
    const config = makeConfig(vaultDir);
    const container = await createTestContainer();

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
    stagedPatchId = result.value.id;
  });

  it("index:rebuild indexes vault pages", async () => {
    const container = await createTestContainer();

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

    const commitResult = await container.writer.commitPatch({
      id: newPatchId(),
      schemaVersion: 1,
      op: "create",
      state: "approved",
      phase: "wiki",
      targetPath: path,
      proposedContent: content,
      rationale: "integration seed",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    });
    expect(commitResult.ok).toBe(true);

    const rebuildResult = await syncIndex({
      search: container.search,
    });
    expect(rebuildResult.ok).toBe(true);
    if (!rebuildResult.ok) return;
    expect(rebuildResult.value.indexed).toBeGreaterThanOrEqual(1);
  });

  it("search returns results for an indexed query", async () => {
    const container = await createTestContainer();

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
    const container = await createTestContainer();

    const result = await searchAndAssemble(
      {
        query: "Git-backed knowledge",
        topK: 5,
        vectorWeight: 0.5,
        minScore: 0,
      },
      { search: container.search },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.contextText.length).toBeGreaterThan(0);
    expect(result.value.citationFooter).toContain("[1]");
    expect(result.value.chunks.length).toBeGreaterThanOrEqual(1);
  });

  it("librarian:run flags short pages as stubs", async () => {
    const container = await createTestContainer();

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

  it("proves the full user story through commit, answer, and maintenance", async () => {
    expect(stagedPatchId).toBeDefined();
    if (stagedPatchId === undefined) {
      throw new Error("Expected the intake story to stage a patch");
    }
    const container = await createTestContainer();
    const approved = await approveAndCommit(
      stagedPatchId,
      "human",
      "integration approval",
      {
        patches: container.patches,
        writer: container.writer,
        vault: container.vault,
        search: container.search,
        decisions: container.decisions,
      },
      { commit: true },
    );
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;
    expect(approved.value.commit.status).toBe("committed");
    if (approved.value.commit.status !== "committed") return;
    expect(approved.value.commit.indexWarning).toBeUndefined();

    const committedSearch = await searchKnowledge(
      {
        query: "Git-backed Markdown",
        topK: 5,
        vectorWeight: 0,
        minScore: 0,
      },
      { search: container.search },
    );
    expect(committedSearch.ok).toBe(true);
    if (!committedSearch.ok) return;
    expect(committedSearch.value.hits.length).toBeGreaterThan(0);

    const answer = await answerQuestion(
      "What uses Git-backed Markdown?",
      { search: container.search },
      { topK: 5, vectorWeight: 0 },
    );
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.answer).toContain("Git-backed");
    expect(answer.value.citations.length).toBeGreaterThan(0);

    const librarian = await runLibrarian(
      {
        vault: container.vault,
        librarian: container.librarian,
        patches: container.patches,
      },
      { dryRun: true, maxCandidates: 20 },
    );
    expect(librarian.ok).toBe(true);
    if (!librarian.ok) return;
    expect(librarian.value.patchesSaved).toBe(0);
  });
});
