import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import type { KnowledgePage, RetrievalHit, RetrievalResult } from "@alexandria/contracts";
import { newPageId } from "@alexandria/domain";
import type { KnowledgeVaultPort } from "@alexandria/application";
import type { SearchIndexPort } from "./ports.js";
import { createSearchPort } from "./create-search-port.js";

const now = new Date().toISOString();

function page(path: string, body: string): KnowledgePage {
  return {
    id: newPageId(),
    schemaVersion: 1,
    kind: "concept",
    status: "published",
    title: path,
    tags: [],
    sourceIds: [],
    claimIds: [],
    createdAt: now,
    updatedAt: now,
    vaultPath: path,
    body,
    wordCount: body.split(/\s+/).length,
  };
}

describe("createSearchPort", () => {
  it("assembles context from index hits + vault pages", async () => {
    const p = page("concepts/a.md", "Alexandria stores knowledge in Git.");
    const hit: RetrievalHit = {
      pageId: p.id,
      vaultPath: p.vaultPath,
      title: p.title,
      score: 1,
      excerpt: p.body,
      tags: [],
      sourceIds: [],
    };
    const index: SearchIndexPort = {
      search: async () =>
        ok({
          query: "git",
          hits: [hit],
          totalFound: 1,
          durationMs: 1,
          usedVector: false,
        } satisfies RetrievalResult),
      index: async () => ok(undefined),
      removeFromIndex: async () => ok(undefined),
      rebuild: async () => ok({ indexed: 0 }),
      clearAll: async () => ok(undefined),
    };
    const vault = {
      getPage: vi.fn(async () => ok(p)),
      listPages: async () => ok([p]),
      pageExists: async () => true,
      getHeadSha: async () => ok("abc"),
    } as unknown as KnowledgeVaultPort;

    const port = createSearchPort({ index, vault, defaultTopK: 8 });
    const assembled = await port.searchAndAssemble({
      query: "git",
      topK: 5,
      vectorWeight: 0,
      minScore: 0,
    });
    expect(assembled.ok).toBe(true);
    if (!assembled.ok) return;
    expect(assembled.value.contextText.toLowerCase()).toContain("git");
    expect(vault.getPage).toHaveBeenCalled();
  });

  it("rebuildIndex clears then reindexes vault pages", async () => {
    const pages = [
      page("concepts/a.md", "one"),
      page("concepts/b.md", "two"),
    ];
    const indexed: string[] = [];
    let cleared = false;
    const index: SearchIndexPort = {
      search: async () =>
        ok({
          query: "",
          hits: [],
          totalFound: 0,
          durationMs: 0,
          usedVector: false,
        }),
      index: async (pg) => {
        indexed.push(pg.vaultPath);
        return ok(undefined);
      },
      removeFromIndex: async () => ok(undefined),
      rebuild: async () => ok({ indexed: 0 }),
      clearAll: async () => {
        cleared = true;
        indexed.length = 0;
        return ok(undefined);
      },
    };
    const vault = {
      getPage: async () => err(appError("PAGE_NOT_FOUND", "n/a")),
      listPages: async () => ok(pages),
      pageExists: async () => true,
      getHeadSha: async () => ok("abc"),
    } as unknown as KnowledgeVaultPort;

    const port = createSearchPort({ index, vault, defaultTopK: 8 });
    const r = await port.rebuildIndex();
    expect(r.ok).toBe(true);
    expect(cleared).toBe(true);
    expect(indexed).toEqual(["concepts/a.md", "concepts/b.md"]);
  });
});
