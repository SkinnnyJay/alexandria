/**
 * Unit tests for the thin pass-through use cases: initVault, syncIndex,
 * searchKnowledge / searchAndAssemble, and runExperiment.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import { newPatchId, newResearchRunId } from "@alexandria/domain";
import type {
  KnowledgePatch,
  ResearchRun,
  RetrievalQuery,
  RetrievalResult,
} from "@alexandria/contracts";
import { initVault } from "./init-vault.js";
import { syncIndex } from "./sync-index.js";
import { searchKnowledge, searchAndAssemble } from "./search-knowledge.js";
import { runExperiment } from "./run-experiment.js";
import type {
  KnowledgeWriterPort,
  ResearchPort,
  SearchPort,
} from "../ports.js";

const now = new Date().toISOString();

function makeSearchPort(overrides: Partial<SearchPort> = {}): SearchPort {
  return {
    search: vi.fn(),
    searchAndAssemble: vi.fn(),
    indexPage: vi.fn(),
    removeFromIndex: vi.fn(),
    rebuildIndex: vi.fn(),
    ...overrides,
  };
}

describe("initVault", () => {
  it("delegates to the writer with the given path", async () => {
    const init = vi.fn(async () => ok(undefined));
    const writer: KnowledgeWriterPort = {
      commitPatch: vi.fn(),
      initVault: init,
    };

    const r = await initVault("/tmp/vault", { writer });

    expect(r.ok).toBe(true);
    expect(init).toHaveBeenCalledWith("/tmp/vault");
  });

  it("propagates a writer failure", async () => {
    const writer: KnowledgeWriterPort = {
      commitPatch: vi.fn(),
      initVault: async () =>
        err(appError("VAULT_NOT_INITIALIZED", "path not writable")),
    };

    const r = await initVault("/tmp/vault", { writer });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("VAULT_NOT_INITIALIZED");
  });
});

describe("syncIndex", () => {
  it("returns the number of indexed pages", async () => {
    const rebuildIndex = vi.fn(async () => ok({ indexed: 7 }));
    const r = await syncIndex({ search: makeSearchPort({ rebuildIndex }) });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.indexed).toBe(7);
    expect(rebuildIndex).toHaveBeenCalledTimes(1);
  });

  it("propagates a rebuild failure", async () => {
    const r = await syncIndex({
      search: makeSearchPort({
        rebuildIndex: async () =>
          err(appError("RETRIEVAL_REBUILD_FAILED", "db locked")),
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("RETRIEVAL_REBUILD_FAILED");
  });
});

describe("searchKnowledge", () => {
  const query: RetrievalQuery = {
    query: "alexandria",
    topK: 5,
    vectorWeight: 0.5,
    minScore: 0,
  };

  it("returns the port's result unchanged", async () => {
    const result: RetrievalResult = {
      query: "alexandria",
      hits: [],
      totalFound: 0,
      durationMs: 1,
      usedVector: false,
    };
    const search = vi.fn(async () => ok(result));

    const r = await searchKnowledge(query, {
      search: makeSearchPort({ search }),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual(result);
    expect(search).toHaveBeenCalledWith(query);
  });

  it("propagates a search failure", async () => {
    const r = await searchKnowledge(query, {
      search: makeSearchPort({
        search: async () =>
          err(appError("RETRIEVAL_INDEX_UNAVAILABLE", "no index")),
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("RETRIEVAL_INDEX_UNAVAILABLE");
  });

  it("searchAndAssemble forwards the context-token budget", async () => {
    const assemble = vi.fn(async () =>
      ok({
        contextText: "",
        chunks: [],
        estimatedTokens: 0,
        citationFooter: "",
      }),
    );

    const r = await searchAndAssemble(
      query,
      { search: makeSearchPort({ searchAndAssemble: assemble }) },
      1234,
    );

    expect(r.ok).toBe(true);
    expect(assemble).toHaveBeenCalledWith(query, 1234);
  });
});

describe("runExperiment", () => {
  const input = {
    name: "exp",
    description: "hypothesis",
    image: "python:3.12",
  };

  function makeRun(): ResearchRun {
    return {
      id: newResearchRunId(),
      schemaVersion: 1,
      name: "exp",
      description: "hypothesis",
      status: "succeeded",
      runner: "python:3.12",
      config: {},
      metrics: [],
      logs: "",
      startedAt: now,
    };
  }

  function makePatch(): KnowledgePatch {
    return {
      id: newPatchId(),
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "research",
      targetPath: "experiments/exp.md",
      proposedContent: "---\n---\nbody",
      rationale: "experiment run",
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
    };
  }

  it("stages the generated patch and returns run + saved patch", async () => {
    const run = makeRun();
    const patch = makePatch();
    const research: ResearchPort = {
      runExperiment: async () => ok({ run, patch }),
    };
    const savePatch = vi.fn(async (p: KnowledgePatch) => ok(p));

    const r = await runExperiment(input, {
      research,
      patches: {
        savePatch,
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      },
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.run).toEqual(run);
    expect(r.value.patch).toEqual(patch);
    expect(savePatch).toHaveBeenCalledWith(patch);
  });

  it("propagates a runner failure without saving a patch", async () => {
    const savePatch = vi.fn();
    const research: ResearchPort = {
      runExperiment: async () =>
        err(appError("DOCKER_RUN_FAILED", "image not found")),
    };

    const r = await runExperiment(input, {
      research,
      patches: {
        savePatch,
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      },
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("DOCKER_RUN_FAILED");
    expect(savePatch).not.toHaveBeenCalled();
  });

  it("propagates a patch-store failure", async () => {
    const research: ResearchPort = {
      runExperiment: async () => ok({ run: makeRun(), patch: makePatch() }),
    };

    const r = await runExperiment(input, {
      research,
      patches: {
        savePatch: async () => err(appError("INTERNAL_ERROR", "disk full")),
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      },
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("INTERNAL_ERROR");
  });
});
