import { describe, it, expect } from "vitest";
import { selectMaintenanceCandidates } from "./candidate-selector.js";
import type { KnowledgePage } from "@alexandria/contracts";
import { newPageId } from "@alexandria/domain";

function makePage(overrides: Partial<KnowledgePage> = {}): KnowledgePage {
  const now = new Date().toISOString();
  return {
    id: newPageId(),
    schemaVersion: 1,
    kind: "concept",
    status: "published",
    title: "Test Page",
    tags: ["tag1"],
    sourceIds: ["src_01JAAAAAAAAAAAAAAAAAAAAAAA"],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: "concepts/test.md",
    body: "A well-written page with enough content here.",
    wordCount: 10,
    ...overrides,
  };
}

describe("selectMaintenanceCandidates", () => {
  it("returns no candidates for healthy pages", () => {
    const page = makePage({
      wordCount: 200,
      claimIds: ["clm_01JAAAAAAAAAAAAAAAAAAAAAAA"],
    });
    const result = selectMaintenanceCandidates([page]);
    expect(result).toHaveLength(0);
  });

  it("flags stale pages", () => {
    const oldDate = new Date(
      Date.now() - 120 * 24 * 60 * 60 * 1000,
    ).toISOString();
    const page = makePage({ updatedAt: oldDate, wordCount: 200 });
    const candidates = selectMaintenanceCandidates([page], {
      staleThresholdDays: 90,
    });
    expect(candidates.some((c) => c.reasons.includes("stale"))).toBe(true);
  });

  it("flags pages with no tags", () => {
    const page = makePage({ tags: [], wordCount: 200 });
    const candidates = selectMaintenanceCandidates([page]);
    expect(candidates.some((c) => c.reasons.includes("no-tags"))).toBe(true);
  });

  it("flags pages with no sources", () => {
    const page = makePage({ sourceIds: [], wordCount: 200 });
    const candidates = selectMaintenanceCandidates([page]);
    expect(candidates.some((c) => c.reasons.includes("no-sources"))).toBe(true);
  });

  it("flags too-short pages", () => {
    const page = makePage({ wordCount: 10 });
    const candidates = selectMaintenanceCandidates([page], {
      shortWordThreshold: 50,
    });
    expect(candidates.some((c) => c.reasons.includes("too-short"))).toBe(true);
  });

  it("flags duplicate titles", () => {
    const pages = [
      makePage({ title: "Duplicate Topic", wordCount: 200 }),
      makePage({ title: "Duplicate Topic", wordCount: 200 }),
    ];
    const candidates = selectMaintenanceCandidates(pages);
    expect(candidates.some((c) => c.reasons.includes("duplicate-title"))).toBe(
      true,
    );
  });

  it("sorts by priority descending", () => {
    const pages = [
      makePage({ tags: [], sourceIds: [], wordCount: 10 }), // many reasons = high priority
      makePage({ tags: [], wordCount: 200 }), // one reason = lower priority
    ];
    const candidates = selectMaintenanceCandidates(pages);
    if (candidates.length >= 2) {
      const first = candidates[0];
      const second = candidates[1];
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      expect(first?.priority).toBeGreaterThanOrEqual(second?.priority ?? 0);
    }
  });

  it("respects maxCandidates", () => {
    const pages = Array.from({ length: 20 }, () => makePage({ tags: [] }));
    const candidates = selectMaintenanceCandidates(pages, { maxCandidates: 5 });
    expect(candidates.length).toBeLessThanOrEqual(5);
  });

  it("skips archived pages", () => {
    const page = makePage({ status: "archived", tags: [] });
    const candidates = selectMaintenanceCandidates([page]);
    expect(candidates).toHaveLength(0);
  });
});
