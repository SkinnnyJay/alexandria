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

describe("non-ASCII content words", () => {
  // Splitting on [^a-z0-9]+ deleted accented words outright: "Ålgård" leaves
  // no fragment long enough to keep. Deleting them shrinks the *union*, and
  // the pair score is shared/union, so stripping the very words that
  // distinguish two subjects inflates their similarity toward 1.0.

  it("does not conflate two subjects whose distinguishing names are non-ASCII", () => {
    // Same sentence frame, entirely different railways. With the names
    // deleted both sides reduce to the shared frame and score a perfect 1.0.
    const alg =
      "The Ålgård and Jæren sections near Sørlandet and Hjørring were electrified before the change.";
    const other =
      "The Kraków and Liège sections near Württemberg and Constitución were not electrified before the change.";

    const pairs = detectConflictPairs([
      page({ vaultPath: "concepts/alg.md", body: alg }),
      page({ vaultPath: "concepts/other.md", body: other }),
    ]);

    expect(pairs).toHaveLength(0);
  });

  it("still detects a real contradiction about a non-ASCII subject", () => {
    // The positive control: the fix must not buy precision by detecting less.
    const claim =
      "The Ålgård and Jæren sections near Sørlandet and Hjørring were electrified before the change.";
    const denial =
      "The Ålgård and Jæren sections near Sørlandet and Hjørring were not electrified before the change.";

    const pairs = detectConflictPairs([
      page({ vaultPath: "concepts/a.md", body: claim }),
      page({ vaultPath: "concepts/b.md", body: denial }),
    ]);

    expect(pairs.length).toBeGreaterThanOrEqual(1);
  });
});

describe("conflict detection at scale", () => {
  const now = new Date().toISOString();
  const mk = (i: number, body: string) => ({
    id: `pg_${String(i).padStart(3, "0")}`,
    schemaVersion: 1 as const,
    kind: "concept" as const,
    status: "published" as const,
    title: `Page ${i}`,
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: `pages/p${i}.md`,
    body,
    wordCount: body.split(/\s+/).length,
  });

  it("finds the same conflicts regardless of how many pages surround them", () => {
    const claim =
      "The Class 800 bi-mode unit is fitted with European Train Control System equipment.";
    const opposite =
      "The Class 800 bi-mode unit is not fitted with European Train Control System equipment.";
    const filler = (i: number) =>
      `Locomotive ${i} was constructed by an established builder and entered regular traffic.`;

    const small = detectConflictPairs([mk(0, claim), mk(1, opposite)]);
    const buried = detectConflictPairs([
      ...Array.from({ length: 300 }, (_, i) => mk(i + 10, filler(i))),
      mk(0, claim),
      mk(1, opposite),
    ]);

    expect(small).toHaveLength(1);
    // The polarity partition and the token index must not lose a pair just
    // because unrelated pages were added around it.
    expect(buried.map((c) => [c.a.vaultPath, c.b.vaultPath])).toEqual(
      small.map((c) => [c.a.vaultPath, c.b.vaultPath]),
    );
  });

  it("stays fast enough to run on a large vault", () => {
    // The previous pairwise scan compared every page against every other and
    // took ~80s for 1,000 pages, which put the librarian out of reach at the
    // scale it is meant for.
    const pages = Array.from({ length: 1200 }, (_, i) =>
      mk(
        i,
        i % 50 === 0
          ? "The signalling system is not fitted to this class of locomotive."
          : `The signalling system is fitted to locomotive number ${i} of this class.`,
      ),
    );

    const started = Date.now();
    detectConflictPairs(pages);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("never pairs a page with itself", () => {
    const both = [
      "The line is electrified at twenty five kilovolts alternating current.",
      "The line is not electrified at twenty five kilovolts alternating current.",
    ].join(" ");
    expect(detectConflictPairs([mk(0, both)])).toEqual([]);
  });
});

describe("negation cues that are not negations", () => {
  const now = new Date().toISOString();
  const mk = (i: number, body: string) => ({
    id: `pg_${i}`,
    schemaVersion: 1 as const,
    kind: "concept" as const,
    status: "published" as const,
    title: `Page ${i}`,
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: `pages/p${i}.md`,
    body,
    wordCount: body.split(/\s+/).length,
  });

  it("does not treat a comparative 'unlike' as a contradiction", () => {
    // Both sentences assert the same fact; the second merely contrasts it with
    // another class. Reading "unlike" as a negation made these a conflict, and
    // the word appears in 10% of a real encyclopedia corpus.
    const a =
      "The exhaust steam manifold was a steel casting welded into the saddle during manufacture.";
    const b =
      "Unlike the smaller standards the exhaust steam manifold was a steel casting welded into the saddle.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toEqual([]);
  });

  it("does not treat 'the opposite direction' as a contradiction", () => {
    const a =
      "The locomotive travelled along the main running line towards the junction at speed.";
    const b =
      "The locomotive travelled along the main running line in the opposite direction at speed.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toEqual([]);
  });

  it("still catches a real negation", () => {
    const a =
      "The Class 800 bi-mode unit is fitted with European Train Control System equipment.";
    const b =
      "The Class 800 bi-mode unit is not fitted with European Train Control System equipment.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toHaveLength(1);
  });
});

describe("measurement conflicts", () => {
  const now = new Date().toISOString();
  const mk = (i: number, body: string) => ({
    id: `pg_${i}`,
    schemaVersion: 1 as const,
    kind: "concept" as const,
    status: "published" as const,
    title: `Page ${i}`,
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: `pages/p${i}.md`,
    body,
    wordCount: body.split(/\s+/).length,
  });

  it("catches two sources giving different top speeds", () => {
    // The disagreement a reference corpus actually contains. The negation pass
    // cannot see this: neither sentence contains a "not".
    const a =
      "The Class 800 bi-mode unit has a maximum service speed of 200 km/h on electrified track.";
    const b =
      "The Class 800 bi-mode unit has a maximum service speed of 225 km/h on electrified track.";
    const found = detectConflictPairs([mk(0, a), mk(1, b)]);

    expect(found).toHaveLength(1);
    expect(found[0]?.kind).toBe("measurement");
    expect(found[0]?.disagreement).toBe("km/h: 200 vs 225");
  });

  it("catches two sources giving different dates", () => {
    const a =
      "The Great Western main line electrification programme was completed in 2019 throughout.";
    const b =
      "The Great Western main line electrification programme was completed in 2020 throughout.";
    const found = detectConflictPairs([mk(0, a), mk(1, b)]);
    expect(found).toHaveLength(1);
    expect(found[0]?.disagreement).toBe("year: 2019 vs 2020");
  });

  it("does not compare quantities in different units", () => {
    // 200 km/h and 124 mph are the same speed written two ways. Comparing
    // across units would report that as a contradiction.
    const a =
      "The locomotive had a maximum recorded service speed of 200 km/h in regular traffic.";
    const b =
      "The locomotive had a maximum recorded service speed of 124 mph in regular traffic.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toEqual([]);
  });

  it("ignores bare numbers that identify rather than measure", () => {
    // Locomotive numbers are not quantities; treating them as such would make
    // every pair of pages about different engines a contradiction.
    const a =
      "Locomotive 1199 was allocated to the depot and worked express services from there.";
    const b =
      "Locomotive 1207 was allocated to the depot and worked express services from there.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toEqual([]);
  });

  it("does not fire when the sentences are merely on the same topic", () => {
    const a =
      "The class was built at Crewe works and had a maximum speed of 100 km/h.";
    const b =
      "The signalling was renewed throughout the route at a cost of 90 million.";
    expect(detectConflictPairs([mk(0, a), mk(1, b)])).toEqual([]);
  });

  it("does not report a page against itself", () => {
    const both =
      "The maximum service speed of 200 km/h applied. The maximum service speed of 225 km/h applied.";
    expect(detectConflictPairs([mk(0, both)])).toEqual([]);
  });

  it("agrees with itself when the quantities match", () => {
    const a =
      "The Class 800 bi-mode unit has a maximum service speed of 200 km/h on electrified track.";
    expect(detectConflictPairs([mk(0, a), mk(1, a)])).toEqual([]);
  });
});
