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
import { approvePatch, rejectPatch } from "./approve-patch.js";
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

function makeContext(
  body = "Alexandria uses Git-backed Markdown.",
): AssembledContext {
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
      searchAndAssemble: async () =>
        ok(makeContext("Git is the source of truth for knowledge.")),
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

    const r = await answerQuestion(
      "What is it?",
      { search, llm },
      {},
      { model: "test-model" },
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.mode).toBe("llm");
    expect(r.value.answer).toContain("knowledge OS");
  });

  it("falls back to extractive when LLM fails", async () => {
    const search: SearchPort = {
      search: vi.fn(),
      searchAndAssemble: async () =>
        ok(makeContext("fallback body content here")),
      indexPage: vi.fn(),
      removeFromIndex: vi.fn(),
      rebuildIndex: vi.fn(),
    };
    const llm: LlmPort = {
      complete: async () => err(appError("LLM_GENERATION_FAILED", "boom")),
    };

    const r = await answerQuestion(
      "q?",
      { search, llm },
      {},
      { model: "test-model" },
    );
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
      vault: {
        getPage: vi.fn(),
        listPages: vi.fn(),
        pageExists: vi.fn(),
        getRawPage: async () => ok(undefined),
        getHeadSha: vi.fn(),
      },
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
    expect(r.error.code).toBe("PATCH_APPROVAL_REQUIRED");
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
      rationale: "r",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };

    const updatePatchState = vi.fn(async () =>
      ok({ ...patch, state: "committed" as const }),
    );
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
        getRawPage: async () => ok(undefined),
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
    expect(updatePatchState).toHaveBeenCalledWith(
      id,
      "committed",
      expect.any(Object),
    );
    expect(indexPage).toHaveBeenCalled();
  });
});

describe("approvePatch", () => {
  it("does not re-approve a patch in a terminal state", async () => {
    const id = newPatchId();
    const updatePatchState = vi.fn();
    const result = await approvePatch(id, "human", "already shipped", {
      patches: {
        getPatch: async () =>
          ok({
            id,
            schemaVersion: 1,
            op: "create",
            state: "committed",
            phase: "compile",
            targetPath: "pages/x.md",
            proposedContent: "---\n---\nbody",
            rationale: "test",
            sourceIds: [],
            claimIds: [],
            createdAt: now,
            updatedAt: now,
          }),
        savePatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState,
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("PATCH_INVALID");
    expect(updatePatchState).not.toHaveBeenCalled();
  });
});

describe("rejectPatch", () => {
  it("records the rejection reason on the patch", async () => {
    const id = newPatchId();
    const patch: KnowledgePatch = {
      id,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "pages/x.md",
      proposedContent: "---\n---\nbody",
      rationale: "test",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };
    const updatePatchState = vi.fn(async () =>
      ok({ ...patch, state: "rejected" as const }),
    );

    const result = await rejectPatch(id, "human", "off topic", {
      patches: {
        getPatch: async () => ok(patch),
        savePatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState,
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.outcome).toBe("rejected");
    expect(result.value.reason).toBe("off topic");
    expect(updatePatchState).toHaveBeenCalledWith(id, "rejected", {
      rejectionReason: "off topic",
    });
  });

  it("does not change a terminal patch back to rejected", async () => {
    const id = newPatchId();
    const updatePatchState = vi.fn();
    const result = await rejectPatch(id, "human", "too late", {
      patches: {
        getPatch: async () =>
          ok({
            id,
            schemaVersion: 1,
            op: "create",
            state: "committed",
            phase: "compile",
            targetPath: "pages/x.md",
            proposedContent: "---\n---\nbody",
            rationale: "test",
            sourceIds: [],
            claimIds: [],
            createdAt: now,
            updatedAt: now,
          }),
        savePatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState,
      },
    });

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error.code).toBe("PATCH_INVALID");
    expect(updatePatchState).not.toHaveBeenCalled();
  });
});

describe("runLibrarian", () => {
  it("reports a failed save without discarding the run", async () => {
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
        getRawPage: async () => ok(undefined),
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

    // Returning `err` here used to throw away `patches` — which can hold
    // patches already committed to Git — leaving the operator to reconstruct
    // from `git log` what actually landed.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.saveErrors).toHaveLength(1);
    expect(r.value.saveErrors[0]).toContain("disk full");
    expect(r.value.patchesSaved).toBe(0);
  });

  it("reports an auto-approved patch whose commit was rejected", async () => {
    const patchId = newPatchId();
    const staged: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1,
      op: "update",
      state: "staged",
      phase: "librarian",
      targetPath: "concepts/a.md",
      proposedContent: "---\n---\nx",
      rationale: "tag normalization",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };
    const stored = new Map<string, KnowledgePatch>();

    const r = await runLibrarian({
      vault: {
        listPages: async () => ok([]),
        getPage: async () => err(appError("PAGE_NOT_FOUND", "x")),
        pageExists: vi.fn(),
        getRawPage: async () => ok(undefined),
        getHeadSha: async () => ok("a".repeat(40)),
      },
      librarian: {
        runPass: async () =>
          ok({
            candidatesFound: 1,
            patchesGenerated: 1,
            skipped: 0,
            patches: [staged],
          }),
      },
      patches: {
        savePatch: async (p) => {
          stored.set(p.id, p);
          return ok(p);
        },
        getPatch: async (id) => {
          const found = stored.get(id);
          return found === undefined
            ? err(appError("PATCH_INVALID", id))
            : ok(found);
        },
        listPatchesByState: vi.fn(),
        updatePatchState: async (id, state, fields) => {
          const found = stored.get(id);
          if (found === undefined) return err(appError("PATCH_INVALID", id));
          const next = { ...found, ...fields, state };
          stored.set(id, next);
          return ok(next);
        },
      },
      approvalMode: "auto-approve-librarian",
      writer: {
        commitPatch: async () =>
          err(appError("VAULT_COMMIT_CONFLICT", "rejected by a hook")),
        initVault: vi.fn(),
      },
      search: {
        indexPage: async () => ok(undefined),
        removeFromIndex: vi.fn(),
        search: vi.fn(),
        searchAndAssemble: vi.fn(),
        rebuildIndex: vi.fn(),
      },
    });

    // A rejected commit arrives as ok({commit:{status:"failed"}}); reporting
    // the run as a full success would claim N patches reached Git when none did.
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.saveErrors).toHaveLength(1);
    expect(r.value.saveErrors[0]).toMatch(/commit failed/);
    expect(r.value.patches).toHaveLength(0);
  });

  it("keeps the patches that succeeded when a later one fails", async () => {
    const good = newPatchId();
    const bad = newPatchId();
    const make = (id: string): KnowledgePatch => ({
      id,
      schemaVersion: 1,
      op: "update",
      state: "staged",
      phase: "librarian",
      targetPath: `concepts/${id}.md`,
      proposedContent: "x",
      rationale: "r",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    });

    const r = await runLibrarian({
      vault: {
        listPages: async () => ok([]),
        getPage: vi.fn(),
        pageExists: vi.fn(),
        getHeadSha: vi.fn(),
        getRawPage: async () => ok(undefined),
      },
      librarian: {
        runPass: async () =>
          ok({
            candidatesFound: 2,
            patchesGenerated: 2,
            skipped: 0,
            patches: [make(good), make(bad)],
          }),
      },
      patches: {
        savePatch: async (p) =>
          p.id === bad ? err(appError("INTERNAL_ERROR", "disk full")) : ok(p),
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      },
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.patchesSaved).toBe(1);
    expect(r.value.patches.map((p) => p.id)).toEqual([good]);
    expect(r.value.saveErrors).toHaveLength(1);
  });
});

function makeRevision(sourceId: string): SourceRevision {
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId: sourceId as SourceRevision["sourceId"],
    rawText: "the spec body",
    contentHash: "f".repeat(64),
    byteSize: 13,
    fetchedAt: now,
    metadata: {},
  };
}

function makeClaim() {
  return {
    id: newClaimId(),
    schemaVersion: 1 as const,
    statement: "the spec says something",
    status: "supported" as const,
    evidenceIds: [],
    confidence: 0.9,
    tags: [],
    extractedAt: now,
    updatedAt: now,
  };
}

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
      listSources: vi.fn(),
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
      // Honours the hints, exactly as the real compilers do: the caller's
      // provenance has to be in the frontmatter it serializes.
      generatePatch: async (_claims, _existingPage, hints) =>
        ok({
          id: newPatchId(),
          schemaVersion: 1,
          op: "create",
          state: "staged",
          phase: "compile",
          targetPath: "pages/x.md",
          proposedContent: `---\ntitle: ${hints?.title ?? ""}\n---\nbody`,
          rationale: "compiled",
          sourceIds: hints?.sourceIds ?? [],
          claimIds: [],
          createdAt: now,
          updatedAt: now,
        }),
    };

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/a.txt", trust: "standard" },
      {
        intake,
        compiler,
        sources,
        patches: {
          savePatch,
          getPatch: vi.fn(),
          listPatchesByState: vi.fn(),
          updatePatchState: vi.fn(),
        },
      },
    );

    expect(r.ok).toBe(true);
    expect(putRevision).toHaveBeenCalled();
    expect(savePatch).toHaveBeenCalled();
    if (!r.ok) return;
    expect(r.value.sourceIds).toContain(sourceId);
    // The title reaches the compiler derived from the filename, so pages are
    // not all called "Synthesized Knowledge Page".
    expect(r.value.proposedContent).toContain("title: a");
  });

  it("prefers the document's own heading over its filename", async () => {
    const sourceId = newSourceId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/141-r-1199-d902031d.md",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const revision: SourceRevision = {
      id: newSourceRevisionId(),
      schemaVersion: 1,
      sourceId,
      rawText:
        "<!-- source: https://example.test/141_R_1199 -->\n" +
        "# 141 R 1199\n\nA preserved SNCF steam locomotive.",
      contentHash: "a".repeat(64),
      byteSize: 48,
      fetchedAt: now,
      metadata: {},
    };

    let seenTitle: string | undefined;
    const r = await intakeSource(
      { kind: "file", uri: source.uri, trust: "standard" },
      {
        intake: { acquire: async () => ok({ source, revision }) },
        compiler: {
          extractEvidence: async () => ok([]),
          extractClaims: async () => ok([makeClaim()]),
          generatePatch: async (_c, _e, hints) => {
            seenTitle = hints?.title;
            return ok({
              id: newPatchId(),
              schemaVersion: 1 as const,
              op: "create" as const,
              state: "staged" as const,
              phase: "compile" as const,
              targetPath: "pages/x.md",
              proposedContent: `---\ntitle: ${hints?.title ?? ""}\n---\nbody`,
              rationale: "compiled",
              sourceIds: [sourceId],
              claimIds: [],
              createdAt: now,
              updatedAt: now,
            });
          },
        },
        sources: {
          upsertSource: async () => ok(source),
          putRevision: async () => ok(undefined),
          getSource: vi.fn(),
          findSourceByUri: vi.fn(),
          findByContentHash: vi.fn(),
          listSources: vi.fn(),
        },
        patches: {
          savePatch: async (p) => ok(p),
          getPatch: vi.fn(),
          listPatchesByState: async () => ok([]),
          updatePatchState: vi.fn(),
        },
      },
    );

    expect(r.ok).toBe(true);
    // A hashed filename makes every title unique by construction, which also
    // means duplicate-title detection can never fire on such a corpus.
    expect(seenTitle).toBe("141 R 1199");
  });

  it("auto-approve-all commits the patch instead of parking it as approved", async () => {
    const sourceId = newSourceId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/notes.txt",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const revision: SourceRevision = {
      id: newSourceRevisionId(),
      schemaVersion: 1,
      sourceId,
      rawText: "alexandria keeps knowledge in git",
      contentHash: "c".repeat(64),
      byteSize: 33,
      fetchedAt: now,
      metadata: {},
    };
    const patchId = newPatchId();
    const staged: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "pages/notes.md",
      proposedContent: "---\n---\nbody",
      rationale: "compiled",
      sourceIds: [sourceId],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };

    const stored = new Map<string, KnowledgePatch>([[patchId, staged]]);
    const commitPatchFn = vi.fn(async () => ok({ commitSha: "d".repeat(40) }));

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/notes.txt", trust: "standard" },
      {
        intake: { acquire: async () => ok({ source, revision }) },
        compiler: {
          extractEvidence: async () => ok([]),
          extractClaims: async () =>
            ok([
              {
                id: newClaimId(),
                schemaVersion: 1,
                statement: "alexandria keeps knowledge in git",
                status: "supported",
                evidenceIds: [],
                confidence: 0.9,
                tags: [],
                extractedAt: now,
                updatedAt: now,
              },
            ]),
          generatePatch: async () => ok(staged),
        },
        sources: {
          upsertSource: async () => ok(source),
          putRevision: async () => ok(undefined),
          getSource: vi.fn(),
          findSourceByUri: vi.fn(),
          listSources: vi.fn(),
          findByContentHash: vi.fn(),
        },
        patches: {
          savePatch: async (p) => {
            stored.set(p.id, p);
            return ok(p);
          },
          getPatch: async (id) => {
            const found = stored.get(id);
            return found === undefined
              ? err(appError("PATCH_INVALID", `no patch ${id}`))
              : ok(found);
          },
          listPatchesByState: async () => ok([]),
          updatePatchState: async (id, state, fields) => {
            const found = stored.get(id);
            if (found === undefined)
              return err(appError("PATCH_INVALID", `no patch ${id}`));
            const next = { ...found, ...fields, state };
            stored.set(id, next);
            return ok(next);
          },
        },
        approvalMode: "auto-approve-all",
        writer: { commitPatch: commitPatchFn, initVault: vi.fn() },
        vault: {
          getPage: async () => err(appError("PAGE_NOT_FOUND", "new page")),
          listPages: async () => ok([]),
          pageExists: async () => false,
          getRawPage: async () => ok(undefined),
          getHeadSha: async () => ok("d".repeat(40)),
        },
        search: {
          indexPage: async () => ok(undefined),
          removeFromIndex: vi.fn(),
          search: vi.fn(),
          searchAndAssemble: vi.fn(),
          rebuildIndex: vi.fn(),
        },
      },
    );

    expect(r.ok).toBe(true);
    expect(commitPatchFn).toHaveBeenCalledOnce();
    if (!r.ok) return;
    expect(r.value.state).toBe("committed");
    expect(r.value.commitSha).toBe("d".repeat(40));
  });

  it("reports a failed auto-commit instead of returning success", async () => {
    const sourceId = newSourceId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/hooked.txt",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const revision: SourceRevision = {
      id: newSourceRevisionId(),
      schemaVersion: 1,
      sourceId,
      rawText: "a vault hook will reject this",
      contentHash: "e".repeat(64),
      byteSize: 29,
      fetchedAt: now,
      metadata: {},
    };
    const patchId = newPatchId();
    const staged: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "pages/hooked.md",
      proposedContent: "---\n---\nbody",
      rationale: "compiled",
      sourceIds: [sourceId],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };
    const stored = new Map<string, KnowledgePatch>([[patchId, staged]]);

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/hooked.txt", trust: "standard" },
      {
        intake: { acquire: async () => ok({ source, revision }) },
        compiler: {
          extractEvidence: async () => ok([]),
          extractClaims: async () =>
            ok([
              {
                id: newClaimId(),
                schemaVersion: 1,
                statement: "a vault hook will reject this",
                status: "supported",
                evidenceIds: [],
                confidence: 0.9,
                tags: [],
                extractedAt: now,
                updatedAt: now,
              },
            ]),
          generatePatch: async () => ok(staged),
        },
        sources: {
          upsertSource: async () => ok(source),
          putRevision: async () => ok(undefined),
          getSource: vi.fn(),
          findSourceByUri: vi.fn(),
          findByContentHash: vi.fn(),
          listSources: vi.fn(),
        },
        patches: {
          savePatch: async (p) => {
            stored.set(p.id, p);
            return ok(p);
          },
          getPatch: async (id) => {
            const found = stored.get(id);
            return found === undefined
              ? err(appError("PATCH_INVALID", `no patch ${id}`))
              : ok(found);
          },
          listPatchesByState: async () => ok([]),
          updatePatchState: async (id, state, fields) => {
            const found = stored.get(id);
            if (found === undefined) return err(appError("PATCH_INVALID", id));
            const next = { ...found, ...fields, state };
            stored.set(id, next);
            return ok(next);
          },
        },
        approvalMode: "auto-approve-all",
        // A pre-commit hook in the vault rejects the write.
        writer: {
          commitPatch: async () =>
            err(appError("VAULT_COMMIT_CONFLICT", "rejected by a hook")),
          initVault: vi.fn(),
        },
        vault: {
          getPage: async () => err(appError("PAGE_NOT_FOUND", "new page")),
          listPages: async () => ok([]),
          pageExists: async () => false,
          getRawPage: async () => ok(undefined),
          getHeadSha: async () => ok("f".repeat(40)),
        },
        search: {
          indexPage: async () => ok(undefined),
          removeFromIndex: vi.fn(),
          search: vi.fn(),
          searchAndAssemble: vi.fn(),
          rebuildIndex: vi.fn(),
        },
      },
    );

    // approveAndCommit reports a commit failure as ok({commit:{status:"failed"}}),
    // so checking `!result.ok` alone would call this a success with nothing in Git.
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toMatch(/rejected by a hook/);
    // The operator needs the id to retry with `patch:commit`.
    expect(r.error.message).toContain(patchId);
  });

  it("updates the page a previous intake produced instead of duplicating it", async () => {
    const sourceId = newSourceId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/spec.md",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };
    const existing: KnowledgePage = {
      id: newPageId(),
      schemaVersion: 1,
      kind: "synthesis",
      status: "published",
      title: "spec",
      tags: ["spec"],
      sourceIds: [sourceId],
      claimIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      vaultPath: "pages/spec.md",
      body: "The first version.",
      wordCount: 3,
    };

    let seenExistingPage: KnowledgePage | undefined;

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/spec.md", trust: "standard" },
      {
        intake: {
          acquire: async () => ok({ source, revision: makeRevision(sourceId) }),
        },
        compiler: {
          extractEvidence: async () => ok([]),
          extractClaims: async () => ok([makeClaim()]),
          generatePatch: async (_claims, existingPage, hints) => {
            seenExistingPage = existingPage;
            return ok({
              id: newPatchId(),
              schemaVersion: 1 as const,
              op: existingPage ? ("update" as const) : ("create" as const),
              state: "staged" as const,
              phase: "compile" as const,
              targetPath: existingPage?.vaultPath ?? "pages/new.md",
              proposedContent: "---\n---\nbody",
              rationale: "compiled",
              sourceIds: hints?.sourceIds ?? [],
              claimIds: [],
              createdAt: now,
              updatedAt: now,
            });
          },
        },
        sources: {
          upsertSource: async () => ok(source),
          putRevision: async () => ok(undefined),
          getSource: vi.fn(),
          findSourceByUri: vi.fn(),
          findByContentHash: vi.fn(),
          listSources: vi.fn(),
        },
        patches: {
          savePatch: async (p) => ok(p),
          getPatch: vi.fn(),
          listPatchesByState: async (state) =>
            ok(
              state === "committed"
                ? [
                    {
                      id: newPatchId(),
                      schemaVersion: 1 as const,
                      op: "create" as const,
                      state: "committed" as const,
                      phase: "compile" as const,
                      targetPath: existing.vaultPath,
                      proposedContent: "---\n---\nold",
                      rationale: "the intake that created the page",
                      sourceIds: [sourceId],
                      claimIds: [],
                      createdAt: now,
                      updatedAt: now,
                    },
                  ]
                : [],
            ),
          updatePatchState: vi.fn(),
        },
        vault: {
          listPages: async () => ok([]),
          // The page the earlier intake committed.
          getPage: async () => ok(existing),
          pageExists: vi.fn(),
          getHeadSha: vi.fn(),
          getRawPage: async () => ok("---\nid: x\n---\nThe first version."),
        },
      },
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Ingesting the same URI twice used to leave two pages with the same
    // title, which the librarian then flagged as duplicates.
    expect(seenExistingPage?.id).toBe(existing.id);
    expect(r.value.op).toBe("update");
    expect(r.value.targetPath).toBe("pages/spec.md");
    expect(r.value.sourceIds).toEqual([sourceId]);
    // An update rewrites the whole file, so it must carry the guard.
    expect(r.value.baseContentHash).toBeDefined();
  });

  it("never targets a hand-written page that merely cites the source", async () => {
    const sourceId = newSourceId();
    const source: Source = {
      id: sourceId,
      schemaVersion: 1,
      kind: "file",
      uri: "/tmp/spec.md",
      trust: "standard",
      tags: [],
      createdAt: now,
      updatedAt: now,
    };

    let seenExistingPage: KnowledgePage | undefined;
    const getPage = vi.fn();

    const r = await intakeSource(
      { kind: "file", uri: "/tmp/spec.md", trust: "standard" },
      {
        intake: {
          acquire: async () => ok({ source, revision: makeRevision(sourceId) }),
        },
        compiler: {
          extractEvidence: async () => ok([]),
          extractClaims: async () => ok([makeClaim()]),
          generatePatch: async (_claims, existingPage) => {
            seenExistingPage = existingPage;
            return ok({
              id: newPatchId(),
              schemaVersion: 1 as const,
              op: existingPage ? ("update" as const) : ("create" as const),
              state: "staged" as const,
              phase: "compile" as const,
              targetPath: existingPage?.vaultPath ?? "pages/new.md",
              proposedContent: "---\n---\nbody",
              rationale: "compiled",
              sourceIds: [sourceId],
              claimIds: [],
              createdAt: now,
              updatedAt: now,
            });
          },
        },
        sources: {
          upsertSource: async () => ok(source),
          putRevision: async () => ok(undefined),
          getSource: vi.fn(),
          findSourceByUri: vi.fn(),
          findByContentHash: vi.fn(),
          listSources: vi.fn(),
        },
        patches: {
          savePatch: async (p) => ok(p),
          getPatch: vi.fn(),
          // No compile-phase patch ever produced a page for this source: the
          // only page citing it was written by a person.
          listPatchesByState: async () => ok([]),
          updatePatchState: vi.fn(),
        },
        vault: {
          listPages: async () => ok([]),
          getPage,
          pageExists: vi.fn(),
          getHeadSha: vi.fn(),
          getRawPage: async () => ok(undefined),
        },
      },
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // Scanning for "any page whose sourceIds contains this id" would have
    // found the hand-written page and rewritten its body.
    expect(seenExistingPage).toBeUndefined();
    expect(getPage).not.toHaveBeenCalled();
    expect(r.value.op).toBe("create");
  });
});
