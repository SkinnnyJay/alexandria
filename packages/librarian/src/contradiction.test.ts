import { describe, it, expect } from "vitest";
import { newPageId } from "@alexandria/domain";
import type { KnowledgePage } from "@alexandria/contracts";
import {
  buildContradictionReviewPatch,
  detectConflictPairs,
  extractClaimSentences,
} from "./contradiction.js";

const now = new Date().toISOString();

function page(overrides: Partial<KnowledgePage> = {}): KnowledgePage {
  return {
    id: newPageId(),
    kind: "concept",
    status: "draft",
    title: "Test Page",
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: "concepts/test.md",
    schemaVersion: 1,
    body: "Short.",
    wordCount: 1,
    ...overrides,
  };
}

describe("extractClaimSentences", () => {
  it("keeps mid-length factual sentences", () => {
    const body =
      "TypeScript is a statically typed language that compiles to JavaScript for safer development.";
    const sentences = extractClaimSentences(
      page({ body, wordCount: body.split(/\s+/).length }),
    );
    expect(sentences.length).toBeGreaterThanOrEqual(1);
    expect(sentences[0]?.text).toContain("TypeScript");
  });
});

describe("detectConflictPairs / buildContradictionReviewPatch", () => {
  it("generates a review patch when two pages make opposing claims", () => {
    const claim =
      "TypeScript is a statically typed language that compiles to JavaScript for safer development.";
    const opposite =
      "TypeScript is not a statically typed language that compiles to JavaScript for safer development.";

    const a = page({
      title: "Typed Languages",
      vaultPath: "concepts/typed.md",
      body: claim,
      wordCount: claim.split(/\s+/).length,
    });
    const b = page({
      title: "Dynamic Languages",
      vaultPath: "concepts/dynamic.md",
      body: opposite,
      wordCount: opposite.split(/\s+/).length,
    });

    const pairs = detectConflictPairs([a, b]);
    expect(pairs.length).toBeGreaterThanOrEqual(1);
    expect(pairs.some((p) => p.a.text.includes("TypeScript"))).toBe(true);

    const patch = buildContradictionReviewPatch([a, b]);
    expect(patch).not.toBeNull();
    if (!patch) return;
    expect(patch.targetPath).toBe("reviews/contradictions.md");
    expect(patch.op).toBe("create");
    expect(patch.proposedContent).toContain(claim);
    expect(patch.proposedContent).toContain(opposite);
    expect(patch.proposedContent).toContain("concepts/typed.md");
    expect(patch.proposedContent).toContain("concepts/dynamic.md");
  });

  it("ignores questions and incidental no/not-less sentences", () => {
    const a = page({
      title: "FAQ",
      vaultPath: "concepts/faq.md",
      body: "What is the best way to store knowledge in a long-running agent vault system?",
      wordCount: 20,
    });
    const b = page({
      title: "Notes",
      vaultPath: "concepts/notes.md",
      body: "There is no single best way to store knowledge in a long-running agent vault system.",
      wordCount: 20,
    });
    // Question vs "no" (bare) should not fire — looksFactual rejects questions;
    // bare "no" is not a strong negation cue.
    expect(detectConflictPairs([a, b])).toHaveLength(0);
  });

  it("returns null when pages make identical claims", () => {
    const claim =
      "TypeScript is a statically typed language that compiles to JavaScript for safer development.";
    const a = page({
      title: "Page A",
      vaultPath: "concepts/a.md",
      body: claim,
      wordCount: claim.split(/\s+/).length,
    });
    const b = page({
      title: "Page B",
      vaultPath: "concepts/b.md",
      body: claim,
      wordCount: claim.split(/\s+/).length,
    });

    expect(detectConflictPairs([a, b])).toHaveLength(0);
    expect(buildContradictionReviewPatch([a, b])).toBeNull();
  });

  it("is idempotent when conflicts are already listed", () => {
    const claim =
      "Alexandria stores knowledge in Git using Markdown files as the canonical format for pages.";
    const opposite =
      "Alexandria does not store knowledge in Git using Markdown files as the canonical format for pages.";

    const a = page({
      title: "Storage A",
      vaultPath: "concepts/storage-a.md",
      body: claim,
      wordCount: claim.split(/\s+/).length,
    });
    const b = page({
      title: "Storage B",
      vaultPath: "concepts/storage-b.md",
      body: opposite,
      wordCount: opposite.split(/\s+/).length,
    });

    const first = buildContradictionReviewPatch([a, b]);
    expect(first).not.toBeNull();
    if (!first) return;

    // Simulate committed review page already present
    const review: KnowledgePage = {
      id: newPageId(),
      kind: "synthesis",
      status: "draft",
      title: "Contradiction review",
      tags: ["librarian"],
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
      vaultPath: "reviews/contradictions.md",
      schemaVersion: 1,
      body: first.proposedContent.replace(/^---[\s\S]*?---\n/, ""),
      wordCount: 50,
    };

    expect(buildContradictionReviewPatch([a, b, review])).toBeNull();
  });
});
