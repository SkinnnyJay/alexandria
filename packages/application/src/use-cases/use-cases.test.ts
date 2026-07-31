/**
 * Unit tests for application use cases with in-memory fakes.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import {
  newPatchId,
  newPageId,
  newSourceId,
  newSourceRevisionId,
  newEvidenceId,
  newClaimId,
} from "@alexandria/domain";
import type {
  KnowledgePatch,
  KnowledgePage,
  AssembledContext,
  Source,
  SourceRevision,
} from "@alexandria/contracts";
import { answerQuestion, verifyAnswer } from "./answer-question.js";
import { commitPatch } from "./commit-patch.js";
import { runLibrarian } from "./run-librarian.js";
import { intakeSource } from "./intake-source.js";
import type {
  SearchPort,
  LlmPort,
  PatchStorePort,
  LibrarianPort,
  IntakePort,
  CompilerPort,
  SourceStorePort,
} from "../ports.js";

const now = new Date().toISOString();

function makeContext(body = "Alexandria uses Git-backed Markdown."): AssembledContext {
  const pageId = newPageId();
  return {
    contextText: `[1] **Alexandria**\n\n${body}\n`,
    chunks: [
      {
        pageId,
        vaultPath: "concepts/alexandria.md",
        title: "Alexandria",
        content: body,
        score: 1,
        citationIndex: 1,
      },
    ],
    estimatedTokens: 20,
    citationFooter: "[1] Alexandria — concepts/alexandria.md",
  };
}

describe("answerQuestion", () => {
  it("returns extractive answer when no LLM", async () => {
    const search: SearchPort = {
      search: vi.fn(),
      searchAndAssemble: async () => ok(makeContext("Git is the source of truth for knowledge.")),
      indexPage: vi.fn(),
      removeFromIndex: vi.fn(),
      rebuildIndex: vi.fn(),
    };

    const r = await answerQuestion("What is Alexandria?", { search });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mode).toBe("extractive");
    expect(r.value.answer).toContain("Git is the source of truth");
    expect(r.value.citations[0]).toContain("[1]");
  });

  it("uses LLM when available", async () => {
    const search: SearchPort = {
      search: vi.fn(),
      searchAndAssemble: async () => ok(makeContext()),
      indexPage: vi.fn(),
      removeFromIndex: vi.fn(),
      rebuildIndex: vi.fn(),
    };
    const llm: LlmPort = {
      complete: async () =>
        ok({
          content: "Alexandria is a knowledge OS [1].",
          usage: { inputTokens: 10, outputTokens: 5, estimatedCostUsd: 0 },
          model: "test",
          truncated: false,
        }),
    };

    const r = await answerQuestion("What is it?", { search, llm }, {}, { model: "test-model" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mode).toBe("llm");
    expect(r.value.answer).toContain("knowledge OS");
  });

  it("falls back to extractive when LLM fails", async () => {
    const search: SearchPort = {
      search: vi.fn(),
      searchAndAssemble: async () => ok(makeContext("fallback body content here")),
      indexPage: vi.fn(),
      removeFromIndex: vi.fn(),
      rebuildIndex: vi.fn(),
    };
    const llm: LlmPort = {
      complete: async () => err(appError("LLM_GENERATION_FAILED", "boom")),
    };

    const r = await answerQuestion("q?", { search, llm }, {}, { model: "test-model" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mode).toBe("extractive");
    expect(r.value.answer).toContain("fallback body");
  });

  it("rejects empty questions", async () => {
    const search = { searchAndAssemble: vi.fn() } as unknown as SearchPort;
    const r = await answerQuestion("   ", { search });
    expect(r.ok).toBe(false);
  });
});

describe("verifyAnswer", () => {
  it("flags unsupported sentences", async () => {
    const ctx = makeContext("The vault uses Git for storage.");
    const r = await verifyAnswer(
      "The vault uses Git for storage. Completely unrelated quantum teleportation claims here.",
      ctx,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.unsupportedClaims.length).toBeGreaterThan(0);
  });
});

describe("commitPatch", () => {
  it("requires approved/validated state", async () => {
    const id = newPatchId();
    const patches: PatchStorePort = {
      getPatch: async () =>
        ok({
          id,
          schemaVersion: 1,
          op: "create",
          state: "staged",
          phase: "compile",
          targetPath: "pages/x.md",
          proposedContent: "---\n---\nbody",
          diff: "",
          rationale: "r",
          sourceIds: [],
          claimIds: [],
          createdAt: now,
          updatedAt: now,
        }),
      savePatch: vi.fn(),
      listPatchesByState: vi.fn(),
      updatePatchState: vi.fn(),
    };

    const r = await commitPatch(id, {
      patches,
      writer: { commitPatch: vi.fn(), initVault: vi.fn() },
      vault: { getPage: vi.fn(), listPages: vi.fn(), pageExists: vi.fn(), getHeadSha: vi.fn() },
      search: {
        search: vi.fn(),
        searchAndAssemble: vi.fn(),
        indexPage: vi.fn(),
        removeFromIndex: vi.fn(),
        rebuildIndex: vi.fn(),
      },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("PATCH_INVALID");
  });

  it("commits, marks committed, then indexes", async () => {
    const id = newPatchId();
    const pageId = newPageId();
    const content = [
      "---",
      `id: ${pageId}`,
      "kind: concept",
      "status: draft",
      "title: T",
      "tags: []",
      "sourceIds: []",
      "claimIds: []",
      `createdAt: ${now}`,
      `updatedAt: ${now}`,
      "vaultPath: concepts/t.md",
      "schemaVersion: 1",
      "---",
      "Body text here.",
    ].join("\n");

    const patch: KnowledgePatch = {
      id,
      schemaVersion: 1,
      op: "create",
      state: "approved",
      phase: "compile",
      targetPath: "concepts/t.md",
      proposedContent: content,
      diff: "",
      rationale: "r",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };

    const updatePatchState = vi.fn(async () => ok({ ...patch, state: "committed" as const }));
    const indexPage = vi.fn(async () => ok(undefined));
    const page: KnowledgePage = {
      id: pageId,
      kind: "concept",
      status: "draft",
      title: "T",
      tags: [],
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
      vaultPath: "concepts/t.md",
      schemaVersion: 1,
      body: "Body text here.",
      wordCount: 3,
    };

    const r = await commitPatch(id, {
      patches: {
        getPatch: async () => ok(patch),
        savePatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState,
      },
      writer: {
        commitPatch: async () => ok({ commitSha: "a".repeat(40) }),
        initVault: vi.fn(),
      },
      vault: {
        getPage: async () => ok(page),
        listPages: vi.fn(),
        pageExists: vi.fn(),
        getHeadSha: vi.fn(),
      },
      search: {
        search: vi.fn(),
        searchAndAssemble: vi.fn(),
        indexPage,
        removeFromIndex: vi.fn(),
        rebuildIndex: vi.fn(),
      },
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commitSha).toHaveLength(40);
    expect(updatePatchState).toHaveBeenCalledWith(id, "committed", expect.any(Object));
    expect(indexPage).toHaveBeenCalled();
  });
});

describe("runLibrarian", () => {
  it("fails when any patch save fails", async () => {
    const patchId = newPatchId();
    const librarian: LibrarianPort = {
      runPass: async () =>
        ok({
          candidatesFound: 1,
          patchesGenerated: 1,
          skipped: 0,
          patches: [
            {
              id: patchId,
              schemaVersion: 1,
              op: "update",
              state: "staged",
              phase: "librarian",
              targetPath: "a.md",
              proposedContent: "x",
              diff: "",
              rationale: "r",
              sourceIds: [],
              claimIds: [],
              createdAt: now,
              updatedAt: now,
            },
          ],
        }),
    };

    const r = await runLibrarian({
      vault: {
        listPages: async () => ok([]),
        getPage: vi.fn(),
        pageExists: vi.fn(),
        getHeadSha: vi.fn(),
      },
      librarian,
      patches: {
        savePatch: async () => err(appError("INTERNAL_ERROR", "disk full")),
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      },
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toContain("1 failed");
  });
});

describe("intakeSource", () => {
  it("upserts source, stores revision, then saves patch", async () => {
    const sourceId = newSourceId();
    const revId = newSourceRevisionId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/a.txt",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const revision: SourceRevision = {
      id: revId,
      schemaVersion: 1,
      sourceId,
      rawText: "hello world from alexandria source",
      contentHash: "b".repeat(64),
      byteSize: 10,
      fetchedAt: now,
      metadata: {},
    };

    const putRevision = vi.fn(async () => ok(undefined));
    const savePatch = vi.fn(async (p: KnowledgePatch) => ok(p));

    const intake: IntakePort = {
      acquire: async () => ok({ source, revision }),
    };
    const sources: SourceStorePort = {
      upsertSource: async () => ok(source),
      getSource: vi.fn(),
      findSourceByUri: vi.fn(),
      findByContentHash: vi.fn(),
      putRevision,
    };
    const compiler: CompilerPort = {
      extractEvidence: async () =>
        ok([
          {
            id: newEvidenceId(),
            schemaVersion: 1,
            sourceId,
            revisionId: revId,
            excerpt: "hello world",
            offsetStart: 0,
            offsetEnd: 11,
            extractedAt: now,
          },
        ]),
      extractClaims: async () =>
        ok([
          {
            id: newClaimId(),
            schemaVersion: 1,
            statement: "hello world",
            status: "supported",
            evidenceIds: [newEvidenceId()],
            confidence: 0.9,
            tags: [],
            extractedAt: now,
            updatedAt: now,
          },
        ]),
      generatePatch: async () =>
        ok({
          id: newPatchId(),
          schemaVersion: 1,
          op: "create",
          state: "staged",
          phase: "compile",
          targetPath: "pages/x.md",
          proposedContent: "---\n---\nbody",
          diff: "",
          rationale: "compiled",
          sourceIds: [],
          claimIds: [],
          createdAt: now,
          updatedAt: now,
        }),
    };

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/a.txt", trust: "standard" },
      { intake, compiler, sources, patches: { savePatch, getPatch: vi.fn(), listPatchesByState: vi.fn(), updatePatchState: vi.fn() } },
    );

    expect(r.ok).toBe(true);
    expect(putRevision).toHaveBeenCalled();
    expect(savePatch).toHaveBeenCalled();
    if (!r.ok) return;
    expect(r.value.sourceIds).toContain(sourceId);
  });
});
