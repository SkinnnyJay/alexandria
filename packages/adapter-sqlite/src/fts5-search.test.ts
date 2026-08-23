import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Fts5SearchIndex } from "./fts5-search.js";
import type { KnowledgePage } from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";
import type { EmbeddingPort } from "@alexandria/application";
import { ok } from "@alexandria/errors";

const TEST_DIMS = 64;

/** Tiny deterministic embedder for hybrid tests (no adapter-llm dependency). */
function makeTestEmbedder(dimensions: number = TEST_DIMS): EmbeddingPort {
  return {
    dimensions,
    model: "test-hash",
    algorithm: "hash-fnv1a",
    async embed(texts: string[]) {
      return ok({
        vectors: texts.map((text) => {
          const vec = new Array<number>(dimensions).fill(0);
          for (const token of text
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean)) {
            let h = 2166136261;
            for (let i = 0; i < token.length; i++) {
              h ^= token.charCodeAt(i);
              h = Math.imul(h, 16777619);
            }
            h = h >>> 0;
            const index = h % dimensions;
            vec[index] = (vec[index] ?? 0) + ((h & 1) === 0 ? 1 : -1);
          }
          const norm = Math.sqrt(vec.reduce((s, x) => s + x * x, 0)) || 1;
          return vec.map((x) => x / norm);
        }),
      });
    },
  };
}

function makePageId(n: number): PageId {
  return `pg_01AAAAAAAAAAAAAAAAAAAAAA0${n}` as PageId;
}

function makePage(
  n: number,
  body: string = `This is the body of document ${n}.`,
): KnowledgePage {
  return {
    id: makePageId(n),
    kind: "concept",
    status: "published",
    title: `Document ${n}`,
    tags: ["tag-a", "tag-b"],
    sourceIds: [],
    claimIds: [],
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    vaultPath: `pages/doc-${n}.md`,
    schemaVersion: 1,
    body,
    wordCount: body.split(" ").length,
  };
}

let idx: Fts5SearchIndex;

beforeEach(() => {
  idx = new Fts5SearchIndex(":memory:");
});

afterEach(() => {
  idx.close();
});

describe("Fts5SearchIndex", () => {
  it("index() then search() returns the indexed page", async () => {
    const page = makePage(1, "The quick brown fox jumps over the lazy dog");
    const indexResult = await idx.index(page);
    expect(indexResult.ok).toBe(true);

    const searchResult = await idx.search({
      query: "quick brown fox",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(searchResult.ok).toBe(true);
    if (!searchResult.ok) return;

    expect(searchResult.value.hits).toHaveLength(1);
    expect(searchResult.value.hits[0]?.pageId).toBe(page.id);
    expect(searchResult.value.hits[0]?.title).toBe("Document 1");
    expect(searchResult.value.usedVector).toBe(false);
  });

  it("search() with non-matching query returns empty hits", async () => {
    await idx.index(makePage(1, "The quick brown fox"));

    const result = await idx.search({
      query: "completely unrelated zephyr",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits).toHaveLength(0);
  });

  it("searches natural-language questions without requiring stop words", async () => {
    await idx.index(
      makePage(1, "Alexandria stores knowledge in Git-backed Markdown."),
    );

    const result = await idx.search({
      query: "What uses Git-backed Markdown?",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits.map((hit) => hit.pageId)).toEqual([makePageId(1)]);
  });

  it("splits terms on internal punctuation instead of welding them", async () => {
    // FTS5's tokenizer splits "AC/DC" into "ac" and "dc". A sanitizer that
    // strips the slash instead of splitting on it searches for "acdc", which
    // is indexed nowhere — and because terms are AND-ed, that one token takes
    // the whole query to zero hits.
    await idx.index(
      makePage(1, "The design is based on the AC/DC 485 series railcar."),
    );

    const result = await idx.search({
      query: "based on the AC/DC 485 series",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits).toHaveLength(1);
  });

  it("drops sub-token fragments too short to be searchable", async () => {
    // "(K&T)" splits to "k" and "t". Both are below the minimum term length,
    // so they must be dropped rather than welded into "kt".
    await idx.index(
      makePage(1, "Purchased for the Kentucky and Tennessee Railway (K&T)."),
    );

    const result = await idx.search({
      query: "Kentucky and Tennessee Railway (K&T)",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits).toHaveLength(1);
  });

  it("removeFromIndex() removes the page from results", async () => {
    const page = makePage(1, "The quick brown fox jumps over the lazy dog");
    await idx.index(page);

    const removeResult = await idx.removeFromIndex(page.id);
    expect(removeResult.ok).toBe(true);

    const searchResult = await idx.search({
      query: "quick brown fox",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(searchResult.ok).toBe(true);
    if (!searchResult.ok) return;
    expect(searchResult.value.hits).toHaveLength(0);
  });

  it("rebuild() re-indexes all pages", async () => {
    await idx.index(makePage(1, "The quick brown fox"));
    await idx.index(makePage(2, "A lazy dog sleeps all day"));

    const rebuildResult = await idx.rebuild();
    expect(rebuildResult.ok).toBe(true);
    if (!rebuildResult.ok) return;
    expect(rebuildResult.value.indexed).toBe(2);

    // Search still works after rebuild
    const result = await idx.search({
      query: "quick brown fox",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits).toHaveLength(1);
  });

  it("re-indexing the same page updates it", async () => {
    const original = makePage(1, "Original content about cats");
    await idx.index(original);

    const updated: KnowledgePage = {
      ...original,
      body: "Updated content about dogs",
    };
    await idx.index(updated);

    const catResult = await idx.search({
      query: "cats",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(catResult.ok && catResult.value.hits).toHaveLength(0);

    const dogResult = await idx.search({
      query: "dogs",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(dogResult.ok && dogResult.value.hits.length).toBe(1);
  });

  it("returns multiple hits ordered by relevance", async () => {
    await idx.index(makePage(1, "fox fox fox fox is very foxy"));
    await idx.index(makePage(2, "one fox is here"));
    await idx.index(makePage(3, "no matching content about zebras"));

    const result = await idx.search({
      query: "fox",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // Pages 1 and 2 match; page 1 should rank higher (more occurrences)
    expect(result.value.hits.length).toBeGreaterThanOrEqual(2);
    expect(result.value.hits[0]?.pageId).toBe(makePageId(1));
  });

  it("filters by tags (AND) and kinds", async () => {
    const a = makePage(1, "shared topic about search");
    a.tags = ["git", "search"];
    a.kind = "concept";
    const b = makePage(2, "shared topic about search");
    b.tags = ["git"];
    b.kind = "entity";
    const c = makePage(3, "shared topic about search");
    c.tags = ["git", "search"];
    c.kind = "entity";
    await idx.index(a);
    await idx.index(b);
    await idx.index(c);

    const byTags = await idx.search({
      query: "shared topic",
      topK: 10,
      vectorWeight: 0,
      minScore: 0,
      tags: ["git", "search"],
    });
    expect(byTags.ok).toBe(true);
    if (!byTags.ok) return;
    expect(byTags.value.hits.map((h) => h.pageId).sort()).toEqual(
      [makePageId(1), makePageId(3)].sort(),
    );

    const byKind = await idx.search({
      query: "shared topic",
      topK: 10,
      vectorWeight: 0,
      minScore: 0,
      kinds: ["concept"],
    });
    expect(byKind.ok).toBe(true);
    if (!byKind.ok) return;
    expect(byKind.value.hits).toHaveLength(1);
    expect(byKind.value.hits[0]?.pageId).toBe(makePageId(1));
  });

  it("does not starve a lexical tag filter behind unrelated high-ranked pages", async () => {
    for (let n = 1; n <= 60; n++) {
      const page = makePage(n, "shared scalable retrieval topic");
      page.tags = n === 60 ? ["target"] : ["other"];
      await idx.index(page);
    }

    const result = await idx.search({
      query: "shared retrieval",
      topK: 1,
      vectorWeight: 0,
      minScore: 0,
      tags: ["target"],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.hits.map((hit) => hit.pageId)).toEqual([
      makePageId(60),
    ]);
  });

  it("clearAll removes orphans so reindex only has current pages", async () => {
    await idx.index(makePage(1, "orphan page about unicorns"));
    await idx.index(makePage(2, "keeper page about alexandria"));

    const cleared = await idx.clearAll();
    expect(cleared.ok).toBe(true);

    // Re-index only page 2 (simulates vault delete of page 1)
    await idx.index(makePage(2, "keeper page about alexandria"));

    const orphan = await idx.search({
      query: "unicorns",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(orphan.ok && orphan.value.hits).toHaveLength(0);

    const keeper = await idx.search({
      query: "alexandria",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(keeper.ok && keeper.value.hits).toHaveLength(1);
  });
});

describe("Fts5SearchIndex hybrid (enableVector)", () => {
  let hybrid: Fts5SearchIndex;

  beforeEach(() => {
    hybrid = new Fts5SearchIndex(":memory:", {
      enableVector: true,
      embedder: makeTestEmbedder(TEST_DIMS),
      dimensions: TEST_DIMS,
    });
  });

  afterEach(() => {
    hybrid.close();
  });

  it("search sets usedVector and ranks the semantically relevant page high", async () => {
    const quantum = makePage(
      1,
      "Quantum entanglement describes correlated particle states across distance. Superposition and qubits matter.",
    );
    quantum.title = "Quantum entanglement primer";

    const tomatoes = makePage(
      2,
      "Tomato gardening tips: water regularly, stake vines, harvest when ripe red fruit appears.",
    );
    tomatoes.title = "Backyard tomato care";

    const chess = makePage(
      3,
      "Chess openings and endgame strategy for tournament players who study pawn structure.",
    );
    chess.title = "Chess strategy notes";

    expect((await hybrid.index(quantum)).ok).toBe(true);
    expect((await hybrid.index(tomatoes)).ok).toBe(true);
    expect((await hybrid.index(chess)).ok).toBe(true);

    const result = await hybrid.search({
      query: "quantum superposition entanglement qubits",
      topK: 5,
      vectorWeight: 0.7,
      minScore: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.usedVector).toBe(true);
    expect(result.value.hits.length).toBeGreaterThanOrEqual(1);
    expect(result.value.hits[0]?.pageId).toBe(quantum.id);
    expect(result.value.hits[0]?.vectorRank).toBeDefined();
  });

  it("enableVector false path still reports usedVector false", async () => {
    await idx.index(makePage(1, "The quick brown fox jumps over the lazy dog"));
    const result = await idx.search({
      query: "quick brown fox",
      topK: 5,
      vectorWeight: 0.5,
      minScore: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.usedVector).toBe(false);
  });

  it("vectorWeight 0 skips KNN and reports usedVector false", async () => {
    await hybrid.index(
      makePage(1, "quantum entanglement superposition qubits"),
    );
    const result = await hybrid.search({
      query: "quantum entanglement",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.usedVector).toBe(false);
    expect(result.value.hits.length).toBeGreaterThanOrEqual(1);
  });

  it("applies hybrid tag filters before vector ranking without an arbitrary KNN window", async () => {
    for (let n = 1; n <= 60; n++) {
      const page = makePage(n, "shared vector retrieval topic");
      page.tags = n === 60 ? ["target"] : ["other"];
      expect((await hybrid.index(page)).ok).toBe(true);
    }

    const result = await hybrid.search({
      query: "shared vector retrieval",
      topK: 1,
      vectorWeight: 1,
      minScore: 0,
      tags: ["target"],
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.usedVector).toBe(true);
    expect(result.value.hits.map((hit) => hit.pageId)).toEqual([
      makePageId(60),
    ]);
  });
});
