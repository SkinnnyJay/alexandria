/**
 * archivePage: staging a delete patch for an existing page.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import { newPageId, newSourceId, newClaimId } from "@alexandria/domain";
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { archivePage } from "./archive-page.js";
import type { KnowledgeVaultPort, PatchStorePort } from "../ports.js";

const now = "2026-01-01T00:00:00.000Z";
const pageId = newPageId();
const sourceId = newSourceId();
const claimId = newClaimId();

const page: KnowledgePage = {
  id: pageId,
  schemaVersion: 1,
  kind: "concept",
  status: "published",
  title: "Retrieval",
  tags: ["search"],
  sourceIds: [sourceId],
  claimIds: [claimId],
  createdAt: now,
  updatedAt: now,
  vaultPath: "concepts/retrieval.md",
  body: "# Retrieval\n\nHybrid BM25 and vector search.",
  wordCount: 6,
};

function ports(
  overrides: {
    getPage?: KnowledgeVaultPort["getPage"];
    savePatch?: PatchStorePort["savePatch"];
  } = {},
) {
  const savePatch =
    overrides.savePatch ?? vi.fn(async (p: KnowledgePatch) => ok(p));
  return {
    savePatch,
    ports: {
      vault: {
        getPage: overrides.getPage ?? (async () => ok(page)),
        listPages: vi.fn(),
        pageExists: vi.fn(),
        getRawPage: async () => ok(undefined),
        getHeadSha: vi.fn(),
      } as KnowledgeVaultPort,
      patches: {
        savePatch,
        getPatch: vi.fn(),
        listPatchesByState: vi.fn(),
        updatePatchState: vi.fn(),
      } as PatchStorePort,
    },
  };
}

describe("archivePage", () => {
  it("stages a delete patch carrying the page's own id", async () => {
    const { ports: p } = ports();
    const result = await archivePage(page.vaultPath, "superseded", p);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.op).toBe("delete");
    expect(result.value.state).toBe("staged");
    // commitPatch removes the page from the read model by id, so a delete
    // patch without targetPageId would leave an orphan row behind.
    expect(result.value.targetPageId).toBe(pageId);
    expect(result.value.targetPath).toBe(page.vaultPath);
    expect(result.value.rationale).toBe("superseded");
  });

  it("carries the page's provenance onto the patch", async () => {
    const { ports: p } = ports();
    const result = await archivePage(page.vaultPath, "superseded", p);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.sourceIds).toEqual([sourceId]);
    expect(result.value.claimIds).toEqual([claimId]);
  });

  it("proposes empty content so the writer removes the file", async () => {
    const { ports: p } = ports();
    const result = await archivePage(page.vaultPath, "superseded", p);
    if (!result.ok) throw new Error("expected ok");
    // The review diff is computed live by `reviewPatch` against the vault's
    // real bytes, so the patch itself carries no stored diff to go stale.
    expect(result.value.proposedContent).toBe("");
  });

  it("rejects a path that escapes the vault before touching the store", async () => {
    const { ports: p, savePatch } = ports();
    const result = await archivePage("../../etc/passwd", "nope", p);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VAULT_PATH_VIOLATION");
    expect(savePatch).not.toHaveBeenCalled();
  });

  it("fails when the page does not exist rather than staging an empty delete", async () => {
    const { ports: p, savePatch } = ports({
      getPage: async () => err(appError("PAGE_NOT_FOUND", "gone")),
    });
    const result = await archivePage("concepts/ghost.md", "nope", p);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAGE_NOT_FOUND");
    expect(savePatch).not.toHaveBeenCalled();
  });
});
