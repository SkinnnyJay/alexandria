/**
 * ClaimStore sync + detect: TP / FP thresholds for Sprint E3.
 */
import { describe, it, expect } from "vitest";
import { newPageId } from "@alexandria/domain";
import type { KnowledgePage, VaultClaim } from "@alexandria/contracts";
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import {
  extractVaultClaimsFromPages,
  detectConflictsFromClaims,
  syncClaimsFromPages,
  type ClaimStoreLike,
} from "./claim-store-sync.js";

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

function memoryClaimStore(): ClaimStoreLike & { claims: VaultClaim[] } {
  const claims: VaultClaim[] = [];
  return {
    claims,
    async upsert(claim: VaultClaim): Promise<Result<VaultClaim>> {
      const i = claims.findIndex((c) => c.id === claim.id);
      if (i >= 0) claims[i] = claim;
      else claims.push(claim);
      return ok(claim);
    },
    async listAll(): Promise<Result<VaultClaim[]>> {
      return ok([...claims]);
    },
    async deleteByPage(pageId: string): Promise<Result<void>> {
      for (let i = claims.length - 1; i >= 0; i--) {
        if (claims[i]?.pageId === pageId) claims.splice(i, 1);
      }
      return ok(undefined);
    },
  };
}

describe("detectConflictsFromClaims", () => {
  it("TP: opposing claims across pages surface a conflict", () => {
    const claim =
      "TypeScript is a statically typed language that compiles to JavaScript for safer development.";
    const opposite =
      "TypeScript is not a statically typed language that compiles to JavaScript for safer development.";

    const claims = extractVaultClaimsFromPages([
      page({
        vaultPath: "concepts/typed.md",
        body: claim,
        wordCount: claim.split(/\s+/).length,
      }),
      page({
        vaultPath: "concepts/dynamic.md",
        body: opposite,
        wordCount: opposite.split(/\s+/).length,
      }),
    ]);

    expect(claims.length).toBeGreaterThanOrEqual(2);
    const pairs = detectConflictsFromClaims(claims);
    expect(pairs.length).toBeGreaterThanOrEqual(1);
  });

  it("FP: identical claims do not conflict", () => {
    const claim =
      "TypeScript is a statically typed language that compiles to JavaScript for safer development.";
    const claims = extractVaultClaimsFromPages([
      page({
        vaultPath: "concepts/a.md",
        body: claim,
        wordCount: claim.split(/\s+/).length,
      }),
      page({
        vaultPath: "concepts/b.md",
        body: claim,
        wordCount: claim.split(/\s+/).length,
      }),
    ]);

    expect(detectConflictsFromClaims(claims)).toHaveLength(0);
  });

  it("FP: skips reviews/ pages and question-like bodies", () => {
    const claims = extractVaultClaimsFromPages([
      page({
        vaultPath: "reviews/contradictions.md",
        body: "TypeScript is a statically typed language that compiles to JavaScript for safer development.",
        wordCount: 20,
      }),
      page({
        vaultPath: "concepts/faq.md",
        body: "What is the best way to store knowledge in a long-running agent vault system?",
        wordCount: 20,
      }),
    ]);
    expect(claims).toHaveLength(0);
    expect(detectConflictsFromClaims(claims)).toHaveLength(0);
  });
});

describe("syncClaimsFromPages", () => {
  it("rebuilds store rows per page", async () => {
    const store = memoryClaimStore();
    const claim =
      "Alexandria stores knowledge in Git using Markdown files as the canonical format for pages.";
    const pages = [
      page({
        vaultPath: "concepts/git.md",
        body: claim,
        wordCount: claim.split(/\s+/).length,
      }),
    ];

    const first = await syncClaimsFromPages(pages, store);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.upserted).toBeGreaterThanOrEqual(1);
    expect(store.claims.length).toBe(first.value.upserted);

    const second = await syncClaimsFromPages(pages, store);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(store.claims.length).toBe(second.value.upserted);
  });
});
