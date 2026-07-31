import { describe, it, expect } from "vitest";
import { stubExpanderWorkflow, tagNormalizerWorkflow } from "./workflows.js";
import { newPageId } from "@alexandria/domain";
import type { KnowledgePage } from "@alexandria/contracts";
import type { MaintenanceCandidate } from "./candidate-selector.js";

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
    const r = await stubExpanderWorkflow.run(
      candidate(page(), ["too-short"]),
    );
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
