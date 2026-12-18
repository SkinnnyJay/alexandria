import { describe, it, expect, vi } from "vitest";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import { newPatchId, newPageId, newSessionId } from "@alexandria/domain";
import type { KnowledgeState, PatchId } from "@alexandria/domain";
import type {
  Decision,
  KnowledgePage,
  KnowledgePatch,
} from "@alexandria/contracts";
import { approveAndCommit } from "./approve-and-commit.js";
import { commitPatch } from "./commit-patch.js";
import { approvePatch, rejectPatch } from "./approve-patch.js";
import type {
  DecisionStorePort,
  KnowledgeVaultPort,
  KnowledgeWriterPort,
  PatchStorePort,
  SearchPort,
} from "../ports.js";

const now = new Date().toISOString();
const SHA = "a".repeat(40);

function makePatch(
  id: PatchId,
  state: KnowledgeState = "staged",
): KnowledgePatch {
  return {
    id,
    schemaVersion: 1,
    op: "create",
    state,
    phase: "compile",
    targetPath: "concepts/t.md",
    proposedContent: "---\nid: x\n---\nBody text here.",
    rationale: "r",
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makePatchStore(initial: KnowledgePatch) {
  let current = initial;
  const updatePatchState = vi.fn(
    async (
      _id: PatchId,
      state: KnowledgeState,
      update?: Partial<KnowledgePatch>,
      expectedState?: KnowledgeState,
    ): Promise<Result<KnowledgePatch>> => {
      if (expectedState !== undefined && current.state !== expectedState) {
        return err(appError("PATCH_INVALID", `Patch is '${current.state}'`));
      }
      current = { ...current, ...(update ?? {}), state };
      return ok(current);
    },
  );
  const patches: PatchStorePort = {
    getPatch: async () => ok(current),
    savePatch: vi.fn(),
    listPatchesByState: vi.fn(),
    updatePatchState,
  };
  return { patches, updatePatchState, currentState: () => current.state };
}

function makeWriter(
  result: Result<{ commitSha: string }> = ok({ commitSha: SHA }),
) {
  const commitPatch = vi.fn(async () => result);
  const writer: KnowledgeWriterPort = { commitPatch, initVault: vi.fn() };
  return { writer, commitPatch };
}

function makeVault(): KnowledgeVaultPort {
  const pageId = newPageId();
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
  return {
    getPage: async () => ok(page),
    listPages: vi.fn(),
    pageExists: vi.fn(),
    getRawPage: async () => ok(undefined),
    getHeadSha: vi.fn(),
  };
}

function makeSearch(indexResult: Result<void> = ok(undefined)) {
  const indexPage = vi.fn(async () => indexResult);
  const search: SearchPort = {
    search: vi.fn(),
    searchAndAssemble: vi.fn(),
    indexPage,
    removeFromIndex: vi.fn(),
    rebuildIndex: vi.fn(),
  };
  return { search, indexPage };
}

describe("approve/commit race", () => {
  it("refuses a reject that lands while the git write is in flight", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id, "approved"));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const writer: KnowledgeWriterPort = {
      commitPatch: vi.fn(async () => {
        await gate;
        return ok({ commitSha: SHA });
      }),
      initVault: vi.fn(),
    };
    const { search } = makeSearch();

    const committing = commitPatch(id, {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });
    await vi.waitFor(() => expect(writer.commitPatch).toHaveBeenCalled());

    const rejected = await rejectPatch(id, "human", "changed my mind", {
      patches: store.patches,
    });
    release();
    const result = await committing;

    expect(rejected.ok).toBe(false);
    expect(result.ok).toBe(true);
    expect(store.currentState()).toBe("committed");
  });

  it("refuses approving an already approved patch", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id, "approved"));
    const r = await approvePatch(id, "human", "again", {
      patches: store.patches,
    });
    expect(r.ok).toBe(false);
    expect(store.updatePatchState).not.toHaveBeenCalled();
  });
});

describe("approveAndCommit", () => {
  it("approves then commits, returning a sha and a decision", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer, commitPatch } = makeWriter();
    const { search, indexPage } = makeSearch();

    const r = await approveAndCommit(id, "human", "looks good", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commit.status).toBe("committed");
    if (r.value.commit.status !== "committed") return;
    expect(r.value.commit.commitSha).toBe(SHA);
    expect(r.value.commit.indexWarning).toBeUndefined();
    expect(r.value.decision.outcome).toBe("approved");
    expect(r.value.decision.patchId).toBe(id);
    expect(r.value.decision.actor).toBe("human");
    expect(commitPatch).toHaveBeenCalledTimes(1);
    expect(indexPage).toHaveBeenCalledTimes(1);
    expect(store.updatePatchState).toHaveBeenNthCalledWith(
      1,
      id,
      "approved",
      undefined,
      "staged",
    );
    expect(store.updatePatchState).toHaveBeenNthCalledWith(
      2,
      id,
      "committing",
      undefined,
      "approved",
    );
    expect(store.updatePatchState).toHaveBeenNthCalledWith(
      3,
      id,
      "committed",
      { commitSha: SHA },
      "committing",
    );
    expect(store.currentState()).toBe("committed");
  });

  it("surfaces indexWarning when the commit lands but indexing fails", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer } = makeWriter();
    const { search } = makeSearch(
      err(appError("RETRIEVAL_INDEX_UNAVAILABLE", "index is locked")),
    );

    const r = await approveAndCommit(id, "policy", "auto", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });

    expect(r.ok).toBe(true);
    if (!r.ok || r.value.commit.status !== "committed")
      throw new Error("expected a commit");
    expect(r.value.commit.commitSha).toBe(SHA);
    expect(r.value.commit.indexWarning).toContain("index is locked");
    expect(r.value.commit.indexWarning).toContain(SHA);
  });

  it("skips the commit entirely when options.commit is false", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer, commitPatch } = makeWriter();
    const { search, indexPage } = makeSearch();

    const r = await approveAndCommit(
      id,
      "human",
      "approve only",
      { patches: store.patches, writer, vault: makeVault(), search },
      { commit: false },
    );

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commit.status).toBe("skipped");
    expect(commitPatch).not.toHaveBeenCalled();
    expect(indexPage).not.toHaveBeenCalled();
    expect(store.updatePatchState).toHaveBeenCalledTimes(1);
    expect(store.currentState()).toBe("approved");
  });

  it("reports the commit failure without rolling back the approval", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer, commitPatch } = makeWriter(
      err(appError("VAULT_COMMIT_CONFLICT", "worktree is dirty")),
    );
    const { search, indexPage } = makeSearch();

    const r = await approveAndCommit(id, "human", "go", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.commit.status).toBe("failed");
    if (r.value.commit.status !== "failed") return;
    expect(r.value.commit.error.message).toBe("worktree is dirty");
    expect(commitPatch).toHaveBeenCalledTimes(1);
    expect(indexPage).not.toHaveBeenCalled();
    expect(store.updatePatchState).toHaveBeenNthCalledWith(
      1,
      id,
      "approved",
      undefined,
      "staged",
    );
    // The failed write hands the patch back so a retry can commit it.
    expect(store.currentState()).toBe("approved");
  });

  it("carries the original AppError code on a failed commit", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer } = makeWriter(
      err(appError("VAULT_LOCK_TIMEOUT", "vault lock held elsewhere")),
    );
    const { search } = makeSearch();

    const r = await approveAndCommit(id, "human", "go", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });

    expect(r.ok).toBe(true);
    if (!r.ok || r.value.commit.status !== "failed")
      throw new Error("expected a failed commit");
    expect(r.value.commit.error.code).toBe("VAULT_LOCK_TIMEOUT");
    expect(r.value.commit.error.message).toBe("vault lock held elsewhere");
  });

  it("returns err and never calls the writer when approval is rejected", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id, "committed"));
    const { writer, commitPatch } = makeWriter();
    const { search } = makeSearch();

    const r = await approveAndCommit(id, "human", "too late", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("PATCH_INVALID");
    expect(commitPatch).not.toHaveBeenCalled();
    expect(store.updatePatchState).not.toHaveBeenCalled();
  });

  it("persists the decision when a decisions port is supplied", async () => {
    const id = newPatchId();
    const sessionId = newSessionId();
    const store = makePatchStore(makePatch(id));
    const { writer } = makeWriter();
    const { search } = makeSearch();
    const save = vi.fn(async (d: Decision) => ok(d));
    const decisions: DecisionStorePort = {
      save,
      get: vi.fn(),
      listByPatch: vi.fn(),
    };

    const r = await approveAndCommit(
      id,
      "human",
      "audited",
      { patches: store.patches, writer, vault: makeVault(), search, decisions },
      { sessionId },
    );

    expect(r.ok).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    const persisted = save.mock.calls[0]?.[0];
    expect(persisted?.outcome).toBe("approved");
    expect(persisted?.patchId).toBe(id);
    expect(persisted?.sessionId).toBe(sessionId);
  });

  it("propagates a decision-store failure as err", async () => {
    const id = newPatchId();
    const store = makePatchStore(makePatch(id));
    const { writer, commitPatch } = makeWriter();
    const { search } = makeSearch();
    const decisions: DecisionStorePort = {
      save: async () => err(appError("INTERNAL_ERROR", "decision db down")),
      get: vi.fn(),
      listByPatch: vi.fn(),
    };

    const r = await approveAndCommit(id, "human", "audited", {
      patches: store.patches,
      writer,
      vault: makeVault(),
      search,
      decisions,
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("INTERNAL_ERROR");
    expect(commitPatch).not.toHaveBeenCalled();
  });
});

describe("an empty decision reason", () => {
  function store(patch: KnowledgePatch) {
    const updatePatchState = vi.fn(async () => ok(patch));
    return {
      updatePatchState,
      patches: {
        savePatch: vi.fn(),
        getPatch: async () => ok(patch),
        listPatchesByState: vi.fn(),
        updatePatchState,
      } as PatchStorePort,
    };
  }

  const staged: KnowledgePatch = {
    id: newPatchId(),
    schemaVersion: 1,
    op: "create",
    state: "staged",
    phase: "compile",
    targetPath: "pages/x.md",
    proposedContent: "---\n---\nbody",
    rationale: "r",
    sourceIds: [],
    claimIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };

  it("is rejected before the patch state is touched", async () => {
    const { patches, updatePatchState } = store(staged);
    const result = await rejectPatch(staged.id, "human", "  ", { patches });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION_FAILED");
    expect(updatePatchState).not.toHaveBeenCalled();
  });

  it("is rejected on the approve path too", async () => {
    const { patches, updatePatchState } = store(staged);
    const result = await approvePatch(staged.id, "human", "", { patches });
    expect(result.ok).toBe(false);
    expect(updatePatchState).not.toHaveBeenCalled();
  });
});
