/**
 * runLibrarian: candidate selection → workflow dispatch → patch collection.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import { newPageId } from "@alexandria/domain";
import type { KnowledgePage, VaultClaim } from "@alexandria/contracts";
import { runLibrarian } from "./scheduler.js";
import type { MaintenanceWorkflow } from "./workflows.js";
import type { ClaimStoreLike } from "./claim-store-sync.js";

const now = new Date().toISOString();
const LONG_AGO = new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString();

/**
 * Claim extraction only keeps sentences of 40+ characters that read as
 * factual — a short "X is Y." is discarded before it reaches the store.
 */
const CLAIMY_BODY =
  "SQLite is a rebuildable read model derived entirely from the Git vault. " +
  "Markdown with YAML frontmatter is the canonical representation of a page.";

function makePage(overrides: Partial<KnowledgePage> = {}): KnowledgePage {
  return {
    id: newPageId(),
    schemaVersion: 1,
    kind: "concept",
    status: "published",
    title: "Test Page",
    tags: ["tag1"],
    sourceIds: ["src_01JAAAAAAAAAAAAAAAAAAAAAAA"],
    claimIds: ["clm_01JAAAAAAAAAAAAAAAAAAAAAAA"],
    createdAt: now,
    updatedAt: now,
    vaultPath: "concepts/test.md",
    body: "A well-written page with enough content here to avoid the stub threshold, repeated for length. ".repeat(
      4,
    ),
    wordCount: 60,
    ...overrides,
  };
}

function fakeStore(): ClaimStoreLike & { upserted: VaultClaim[] } {
  const upserted: VaultClaim[] = [];
  return {
    upserted,
    upsert: async (claim) => {
      upserted.push(claim);
      return ok(claim);
    },
    listAll: async () => ok(upserted),
    deleteByPage: async () => ok(undefined),
  };
}

describe("runLibrarian", () => {
  it("finds nothing to do in a healthy vault", async () => {
    const result = await runLibrarian([makePage()]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidatesFound).toBe(0);
    expect(result.value.patchesGenerated).toBe(0);
    expect(result.value.skipped).toBe(0);
  });

  it("dispatches a builtin workflow to a page that needs it", async () => {
    const result = await runLibrarian([makePage({ tags: [] })]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidatesFound).toBe(1);
    expect(result.value.patchesGenerated).toBeGreaterThan(0);
    expect(result.value.patches.every((p) => p.phase === "librarian")).toBe(
      true,
    );
  });

  it("runs an extra workflow alongside the builtins", async () => {
    const extra: MaintenanceWorkflow = {
      name: "test.custom",
      handles: ["no-tags"],
      run: vi.fn(async () => ok(null)),
    };
    const result = await runLibrarian([makePage({ tags: [] })], {
      extraWorkflows: [extra],
    });
    expect(result.ok).toBe(true);
    expect(extra.run).toHaveBeenCalledOnce();
  });

  it("skips a page whose workflow fails, and keeps going", async () => {
    const exploding: MaintenanceWorkflow = {
      name: "test.explodes",
      handles: ["no-tags"],
      run: async () => err(appError("INTERNAL_ERROR", "workflow blew up")),
    };
    const result = await runLibrarian([makePage({ tags: [] })], {
      extraWorkflows: [exploding],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The failure is counted, not swallowed — and the builtin still ran.
    expect(result.value.skipped).toBe(1);
    expect(result.value.patchesGenerated).toBeGreaterThan(0);
  });

  it("does not count a workflow that declines to act as skipped", async () => {
    const declines: MaintenanceWorkflow = {
      name: "test.declines",
      handles: ["no-tags"],
      run: async () => ok(null),
    };
    const result = await runLibrarian([makePage({ tags: [] })], {
      extraWorkflows: [declines],
    });
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.skipped).toBe(0);
  });

  it("only dispatches workflows that declare the candidate's reason", async () => {
    const wrongReason: MaintenanceWorkflow = {
      name: "test.wrong-reason",
      handles: ["duplicate-title"],
      run: vi.fn(async () => ok(null)),
    };
    await runLibrarian([makePage({ tags: [] })], {
      extraWorkflows: [wrongReason],
    });
    expect(wrongReason.run).not.toHaveBeenCalled();
  });

  it("honours maxCandidates", async () => {
    const pages = Array.from({ length: 5 }, (_, i) =>
      makePage({ tags: [], vaultPath: `concepts/p${i}.md` }),
    );
    const result = await runLibrarian(pages, { maxCandidates: 2 });
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.candidatesFound).toBe(2);
  });

  it("syncs the ClaimStore on a real run", async () => {
    const store = fakeStore();
    const page = makePage({
      body: CLAIMY_BODY,
    });
    const result = await runLibrarian([page], { claimStore: store });
    expect(result.ok).toBe(true);
    expect(store.upserted.length).toBeGreaterThan(0);
  });

  it("does not write to the ClaimStore on a dry run", async () => {
    const store = fakeStore();
    const page = makePage({
      body: CLAIMY_BODY,
    });
    const result = await runLibrarian([page], {
      claimStore: store,
      dryRun: true,
    });
    expect(result.ok).toBe(true);
    // A dry run is supposed to change nothing — including the read model.
    expect(store.upserted).toHaveLength(0);
  });

  it("keeps going when the ClaimStore sync fails", async () => {
    const store: ClaimStoreLike = {
      upsert: async () => err(appError("INTERNAL_ERROR", "store is down")),
      listAll: async () => ok([]),
      deleteByPage: async () => ok(undefined),
    };
    const page = makePage({
      body: CLAIMY_BODY,
    });
    const result = await runLibrarian([page], { claimStore: store });
    // A broken read model must not fail the whole maintenance pass.
    expect(result.ok).toBe(true);
  });

  it("stages a contradiction review patch when pages disagree", async () => {
    const pages = [
      makePage({
        vaultPath: "concepts/a.md",
        title: "A",
        body: "Hybrid vector search is enabled by default in Alexandria vaults.",
      }),
      makePage({
        vaultPath: "concepts/b.md",
        title: "B",
        body: "Hybrid vector search is not enabled by default in Alexandria vaults.",
      }),
    ];
    const result = await runLibrarian(pages);
    if (!result.ok) throw new Error("expected ok");
    const review = result.value.patches.find((p) =>
      p.targetPath.includes("contradiction"),
    );
    expect(review).toBeDefined();
  });

  it("handles an empty vault", async () => {
    const result = await runLibrarian([]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.candidatesFound).toBe(0);
    expect(result.value.patches).toEqual([]);
  });

  it("treats a stale page as a candidate", async () => {
    const result = await runLibrarian([makePage({ updatedAt: LONG_AGO })]);
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.candidatesFound).toBe(1);
    expect(result.value.patchesGenerated).toBeGreaterThan(0);
  });
});

describe("one patch per page", () => {
  it("chains several workflows into a single cumulative patch", async () => {
    // This page trips no-tags, too-short, no-sources and no-claims at once.
    const page = makePage({
      tags: [],
      sourceIds: [],
      claimIds: [],
      body: "Too short.",
      wordCount: 2,
    });

    const result = await runLibrarian([page]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.candidatesFound).toBe(1);
    // One patch, not one per matching workflow: a patch replaces the whole
    // file, so rivals for a single page can never all apply.
    const forPage = result.value.patches.filter(
      (p) => p.targetPath === page.vaultPath,
    );
    expect(forPage).toHaveLength(1);
  });

  it("names every workflow that contributed in the rationale", async () => {
    const result = await runLibrarian([
      makePage({
        tags: [],
        sourceIds: [],
        claimIds: [],
        body: "Short.",
        wordCount: 1,
      }),
    ]);
    if (!result.ok) throw new Error("expected ok");
    const patch = result.value.patches.find((p) =>
      p.targetPath.startsWith("concepts/"),
    );
    expect(patch).toBeDefined();
    // Several changes were folded in, so the reviewer is told about all of them.
    expect(patch?.rationale.split(";").length).toBeGreaterThan(1);
  });

  it("carries every workflow's edit into the final proposed content", async () => {
    const page = makePage({ tags: [], body: "Short.", wordCount: 1 });
    const result = await runLibrarian([page]);
    if (!result.ok) throw new Error("expected ok");
    const patch = result.value.patches.find(
      (p) => p.targetPath === page.vaultPath,
    );
    expect(patch).toBeDefined();
    // The tag normalizer's output and the stub expander's output are both in
    // the one patch, rather than in two that overwrite each other.
    expect(patch?.proposedContent).toMatch(/tags:\s*\n\s+- /);
    expect(patch?.proposedContent).toContain("## Overview");
  });
});
