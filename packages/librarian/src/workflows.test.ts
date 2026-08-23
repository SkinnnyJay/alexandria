import { describe, it, expect } from "vitest";
import {
  stubExpanderWorkflow,
  tagNormalizerWorkflow,
  splitLongPageWorkflow,
  builtinWorkflows,
} from "./workflows.js";
import { newPageId } from "@alexandria/domain";
import type { KnowledgePage } from "@alexandria/contracts";
import type {
  MaintenanceCandidate,
  MaintenanceReason,
} from "./candidate-selector.js";

const now = new Date().toISOString();

function page(overrides: Partial<KnowledgePage> = {}): KnowledgePage {
  return {
    id: newPageId(),
    kind: "concept",
    status: "draft",
    title: "Hybrid Retrieval",
    tags: ["search", "git"],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: "concepts/hybrid.md",
    schemaVersion: 1,
    body: "Short.",
    wordCount: 1,
    ...overrides,
  };
}

function candidate(
  p: KnowledgePage,
  reasons: MaintenanceCandidate["reasons"],
): MaintenanceCandidate {
  return { page: p, reasons, priority: 1 };
}

describe("stubExpanderWorkflow", () => {
  it("expands short pages into a structured outline", async () => {
    const r = await stubExpanderWorkflow.run(candidate(page(), ["too-short"]));
    expect(r.ok).toBe(true);
    if (!r.ok || r.value === null) return;
    expect(r.value.proposedContent).toContain("## Overview");
    expect(r.value.proposedContent).toContain("## Open questions");
    expect(r.value.proposedContent).toContain("Hybrid Retrieval");
    expect(r.value.proposedContent).toContain("Related: search");
    expect(r.value.proposedContent).not.toContain("Librarian note:");
  });

  it("skips pages already expanded", async () => {
    const r = await stubExpanderWorkflow.run(
      candidate(
        page({
          body: "x\n\n## Open questions\n\n- a",
          wordCount: 5,
        }),
        ["too-short"],
      ),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBeNull();
  });
});

describe("tagNormalizerWorkflow", () => {
  it("infers tags from title when missing", async () => {
    const r = await tagNormalizerWorkflow.run(
      candidate(page({ tags: [] }), ["no-tags"]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.value === null) return;
    expect(r.value.proposedContent).toMatch(/tags:/);
  });
});

/**
 * Every reason the selector can emit, as a runtime value.
 *
 * Typed as `Record<MaintenanceReason, true>`, so adding a member to the union
 * without listing it here is a compile error — which is what keeps the
 * coverage assertion below honest as the reason set grows.
 */
const ALL_REASONS: Record<MaintenanceReason, true> = {
  stale: true,
  "no-sources": true,
  "no-tags": true,
  "too-short": true,
  "too-long": true,
  "duplicate-title": true,
  "no-claims": true,
};

describe("builtin workflow coverage", () => {
  it("handles every reason the candidate selector can produce", () => {
    // `too-long` was produced by the selector and handled by nothing, so a page
    // could be selected as a candidate and then silently dropped.
    const handled = new Set(builtinWorkflows.flatMap((w) => w.handles));
    const unhandled = Object.keys(ALL_REASONS).filter((r) => !handled.has(r));
    expect(unhandled).toEqual([]);
  });

  it("declares no handler for a reason that cannot be produced", () => {
    // A workflow keyed to a nonexistent reason is dead code that reads as a
    // live feature — `librarian.resolve-contradiction` was exactly that.
    const known = new Set(Object.keys(ALL_REASONS));
    const phantom = builtinWorkflows
      .flatMap((w) => w.handles.map((h) => [w.name, h] as const))
      .filter(([, h]) => !known.has(h));
    expect(phantom).toEqual([]);
  });

  it("gives every workflow a unique name", () => {
    const names = builtinWorkflows.map((w) => w.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("splitLongPageWorkflow", () => {
  it("flags an over-long page once and is idempotent", async () => {
    const p = page({ body: "word ".repeat(6000), wordCount: 6000 });
    const candidate: MaintenanceCandidate = {
      page: p,
      reasons: ["too-long"],
      priority: 1,
    };

    const first = await splitLongPageWorkflow.run(candidate);
    expect(first.ok).toBe(true);
    if (!first.ok || first.value === null) throw new Error("expected a patch");
    expect(first.value.proposedContent).toContain("consider splitting");

    const second = await splitLongPageWorkflow.run({
      ...candidate,
      page: { ...p, body: `${p.body}\n\nconsider splitting` },
    });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value).toBeNull();
  });

  it("ignores a candidate that is not too long", async () => {
    const r = await splitLongPageWorkflow.run({
      page: page(),
      reasons: ["no-tags"],
      priority: 1,
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toBeNull();
  });
});

describe("tag inference from non-ASCII titles", () => {
  it("keeps accented words whole instead of stripping their letters", async () => {
    // "Zürich Ålgård" produced the tags "zrich" and "lgrd": persisted to Git,
    // shown to the reader, and matched by no tag filter anyone would type.
    const r = await tagNormalizerWorkflow.run(
      candidate(page({ title: "Zürich Ålgård", tags: [] }), ["no-tags"]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok || r.value === null) return;
    expect(r.value.proposedContent).toContain("zürich");
    expect(r.value.proposedContent).toContain("ålgård");
    expect(r.value.proposedContent).not.toContain("zrich");
  });
});
