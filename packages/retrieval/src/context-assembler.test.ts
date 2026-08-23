import { describe, it, expect } from "vitest";
import { assembleContext } from "./context-assembler.js";
import type { RetrievalHit, KnowledgePage } from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";

function makePageId(n: number): PageId {
  return `pg_01AAAAAAAAAAAAAAAAAAAAAA0${n}` as PageId;
}

function makeHit(n: number, score: number = 1 - n * 0.1): RetrievalHit {
  return {
    pageId: makePageId(n) as PageId,
    vaultPath: `pages/page-${n}.md`,
    title: `Page ${n}`,
    excerpt: `Excerpt ${n}`,
    score,
    tags: [],
    sourceIds: [],
  };
}

function makePage(
  n: number,
  body: string = `Body of page ${n}.`,
): KnowledgePage {
  return {
    id: makePageId(n) as PageId,
    kind: "concept",
    status: "published",
    title: `Page ${n}`,
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    vaultPath: `pages/page-${n}.md`,
    schemaVersion: 1,
    body,
    wordCount: body.split(" ").length,
  };
}

describe("assembleContext", () => {
  it("produces numbered sections for each hit", () => {
    const hits = [makeHit(1), makeHit(2), makeHit(3)];
    const pages = new Map<PageId, KnowledgePage>([
      [makePageId(1), makePage(1)],
      [makePageId(2), makePage(2)],
      [makePageId(3), makePage(3)],
    ]);

    const result = assembleContext(hits, pages);

    expect(result.chunks).toHaveLength(3);
    expect(result.chunks[0]?.citationIndex).toBe(1);
    expect(result.chunks[1]?.citationIndex).toBe(2);
    expect(result.chunks[2]?.citationIndex).toBe(3);
    expect(result.contextText).toContain("[1] **Page 1**");
    expect(result.contextText).toContain("[2] **Page 2**");
    expect(result.contextText).toContain("[3] **Page 3**");
  });

  it("respects maxTokens budget", () => {
    // Each page body is ~200 chars → ~50 tokens per page
    const longBody = "word ".repeat(200); // 1000 chars → ~250 tokens
    const hits = [makeHit(1, 0.9), makeHit(2, 0.8), makeHit(3, 0.7)];
    const pages = new Map<PageId, KnowledgePage>([
      [makePageId(1), makePage(1, longBody)],
      [makePageId(2), makePage(2, longBody)],
      [makePageId(3), makePage(3, longBody)],
    ]);

    // Budget of 300 tokens fits only 1 page (~250 tokens each)
    const result = assembleContext(hits, pages, 300);

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]?.title).toBe("Page 1");
  });

  it("skips hits with no matching page", () => {
    const hits = [makeHit(1), makeHit(2)];
    const pages = new Map<PageId, KnowledgePage>([
      // Only page 1 in map
      [makePageId(1), makePage(1)],
    ]);

    const result = assembleContext(hits, pages);
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]?.title).toBe("Page 1");
  });

  it("citationFooter lists all included pages", () => {
    const hits = [makeHit(1), makeHit(2)];
    const pages = new Map<PageId, KnowledgePage>([
      [makePageId(1), makePage(1)],
      [makePageId(2), makePage(2)],
    ]);

    const result = assembleContext(hits, pages);
    expect(result.citationFooter).toContain("[1] Page 1 — pages/page-1.md");
    expect(result.citationFooter).toContain("[2] Page 2 — pages/page-2.md");
  });

  it("returns empty context for empty hits", () => {
    const result = assembleContext([], new Map());
    expect(result.chunks).toHaveLength(0);
    expect(result.contextText).toBe("");
    expect(result.citationFooter).toBe("");
    expect(result.estimatedTokens).toBe(0);
  });
});
