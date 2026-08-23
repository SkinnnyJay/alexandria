/**
 * Unit tests for listPatches with an in-memory PatchStorePort fake.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import { newPatchId } from "@alexandria/domain";
import type { KnowledgeState } from "@alexandria/domain";
import type { KnowledgePatch } from "@alexandria/contracts";
import { listPatches, reviewPatch } from "./list-patches.js";
import type { PatchStorePort, KnowledgeVaultPort } from "../ports.js";

const now = new Date().toISOString();

function makePatch(state: KnowledgeState): KnowledgePatch {
  return {
    id: newPatchId(),
    schemaVersion: 1,
    op: "create",
    state,
    phase: "compile",
    targetPath: "concepts/t.md",
    proposedContent: "# T\n",
    rationale: "r",
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makeStore(
  listPatchesByState: PatchStorePort["listPatchesByState"],
): PatchStorePort {
  return {
    savePatch: vi.fn(),
    getPatch: vi.fn(),
    listPatchesByState,
    updatePatchState: vi.fn(),
  } as unknown as PatchStorePort;
}

describe("listPatches", () => {
  it("returns the patches the store reports", async () => {
    const patches = [makePatch("staged"), makePatch("staged")];
    const patches$ = makeStore(vi.fn(async () => ok(patches)));

    const result = await listPatches({ patches: patches$ });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(patches);
    expect(patches$.listPatchesByState).toHaveBeenCalledWith("staged");
  });

  it("propagates the store error unchanged", async () => {
    const error = appError("INTERNAL_ERROR", "db down");
    const patches$ = makeStore(vi.fn(async () => err(error)));

    const result = await listPatches({ patches: patches$ });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe(error);
  });

  it("respects a non-default state filter", async () => {
    const approved = [makePatch("approved")];
    const patches$ = makeStore(vi.fn(async () => ok(approved)));

    const result = await listPatches({ patches: patches$ }, "approved");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(approved);
    expect(patches$.listPatchesByState).toHaveBeenCalledWith("approved");
  });
});

describe("reviewPatch", () => {
  const patchId = newPatchId();

  /** A page as it actually sits on disk: hand-authored key order and quoting. */
  const ON_DISK = [
    "---",
    'title: "Hand Written"',
    "schemaVersion: 1",
    "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
    "vaultPath: concepts/hand.md",
    "kind: concept",
    "status: published",
    "createdAt: 2026-01-01T00:00:00.000Z",
    "updatedAt: 2026-01-01T00:00:00.000Z",
    "tags: [alpha]",
    "sourceIds: []",
    "claimIds: []",
    "---",
    "Body text.",
  ].join("\n");

  const PROPOSED = [
    "---",
    "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
    "kind: concept",
    "status: published",
    "title: Hand Written",
    "tags:",
    "  - alpha",
    "  - beta",
    "sourceIds: []",
    "claimIds: []",
    "createdAt: 2026-01-01T00:00:00.000Z",
    "updatedAt: 2026-01-01T00:00:00.000Z",
    "vaultPath: concepts/hand.md",
    "schemaVersion: 1",
    "---",
    "Body text.",
  ].join("\n");

  function makePatch(overrides: Partial<KnowledgePatch> = {}): KnowledgePatch {
    return {
      id: patchId,
      schemaVersion: 1,
      op: "update",
      state: "staged",
      phase: "librarian",
      targetPath: "concepts/hand.md",
      proposedContent: PROPOSED,
      rationale: "add a tag",
      sourceIds: [],
      claimIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    };
  }

  function ports(raw: string | undefined, patch = makePatch()) {
    return {
      patches: {
        savePatch: vi.fn(),
        getPatch: async () => ok(patch),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      } as PatchStorePort,
      vault: {
        getPage: vi.fn(),
        listPages: vi.fn(),
        pageExists: vi.fn(),
        getHeadSha: vi.fn(),
        getRawPage: async () => ok(raw),
      } as KnowledgeVaultPort,
    };
  }

  it("shows the reflow a normalized diff would have hidden", async () => {
    const result = await reviewPatch(patchId, ports(ON_DISK));
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // The intended change.
    expect(result.value.diff).toContain("+  - beta");
    // And the frontmatter rewrite that rides along with it. Diffing two
    // re-serializations would cancel both of these out.
    expect(result.value.diff).toContain('-title: "Hand Written"');
    expect(result.value.diff).toContain("-tags: [alpha]");
    expect(result.value.targetExists).toBe(true);
  });

  it("treats a missing target as a pure create", async () => {
    const result = await reviewPatch(
      patchId,
      ports(undefined, makePatch({ op: "create" })),
    );
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.targetExists).toBe(false);
    expect(result.value.diff).toContain("+id: pg_");
    expect(result.value.diff.split("\n").slice(2).join("\n")).not.toMatch(
      /^-/m,
    );
  });

  it("renders a delete as the removal of what is there now", async () => {
    const result = await reviewPatch(
      patchId,
      ports(ON_DISK, makePatch({ op: "delete", proposedContent: "" })),
    );
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.diff).toContain("-Body text.");
    expect(result.value.diff.split("\n").slice(2).join("\n")).not.toMatch(
      /^\+/m,
    );
  });

  it("reports no diff when the vault already holds the proposed bytes", async () => {
    const result = await reviewPatch(patchId, ports(PROPOSED));
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.diff).toBe("");
  });

  it("rejects a patch whose target path escapes the vault", async () => {
    const result = await reviewPatch(
      patchId,
      ports(ON_DISK, makePatch({ targetPath: "../../etc/passwd" })),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VAULT_PATH_VIOLATION");
  });
});
