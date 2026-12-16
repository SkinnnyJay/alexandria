/**
 * Sync page claim-sentences into ClaimStore and detect conflicts.
 *
 * @packageDocumentation
 */
import type { KnowledgePage, VaultClaim } from "@alexandria/contracts";
import { VaultClaimSchema } from "@alexandria/contracts";
import { newClaimId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import type { ConflictPair } from "./contradiction.js";
import { extractClaimSentences, detectConflictPairs } from "./contradiction.js";

export interface ClaimStoreLike {
  upsert(claim: VaultClaim): Promise<Result<VaultClaim>>;
  /** Optional bulk path; callers fall back to `upsert` when absent. */
  upsertMany?(claims: VaultClaim[]): Promise<Result<{ upserted: number }>>;
  listAll(): Promise<Result<VaultClaim[]>>;
  deleteByPage(pageId: string): Promise<Result<void>>;
}

/** Deterministic vault claims from page bodies (no store I/O). */
export function extractVaultClaimsFromPages(
  pages: KnowledgePage[],
): VaultClaim[] {
  const now = new Date().toISOString();
  const claims: VaultClaim[] = [];
  for (const page of pages) {
    if (page.vaultPath.startsWith("reviews/")) continue;
    for (const s of extractClaimSentences(page)) {
      claims.push(
        VaultClaimSchema.parse({
          id: newClaimId(),
          schemaVersion: 1,
          pageId: page.id,
          vaultPath: page.vaultPath,
          statement: s.text,
          polarity: s.hasNegation ? "negated" : "asserted",
          confidence: 0.5,
          createdAt: now,
        }),
      );
    }
  }
  return claims;
}

/**
 * Rebuild ClaimStore rows from page bodies (deterministic extraction).
 */
export async function syncClaimsFromPages(
  pages: KnowledgePage[],
  store: ClaimStoreLike,
): Promise<Result<{ upserted: number }>> {
  const claims = extractVaultClaimsFromPages(pages);
  const pageIds = new Set(
    pages.filter((p) => !p.vaultPath.startsWith("reviews/")).map((p) => p.id),
  );
  for (const pageId of pageIds) {
    const del = await store.deleteByPage(pageId);
    if (!del.ok) return del;
  }
  if (store.upsertMany !== undefined) {
    const saved = await store.upsertMany(claims);
    if (!saved.ok) return saved;
    return ok({ upserted: claims.length });
  }
  for (const claim of claims) {
    const saved = await store.upsert(claim);
    if (!saved.ok) return saved;
  }
  return ok({ upserted: claims.length });
}

/**
 * Detect conflicts from VaultClaims by synthesizing minimal pages
 * and reusing the sentence-level detector (structured polarity preserved).
 */
export function detectConflictsFromClaims(
  claims: VaultClaim[],
): ConflictPair[] {
  const byPath = new Map<string, KnowledgePage>();
  for (const c of claims) {
    const existing = byPath.get(c.vaultPath);
    const line =
      c.polarity === "negated"
        ? `It is not the case that ${c.statement}.`
        : `${c.statement}.`;
    const body = existing ? `${existing.body}\n${line}` : line;
    byPath.set(c.vaultPath, {
      id: c.pageId,
      schemaVersion: 1,
      kind: "concept",
      status: "published",
      // The file name, not the path: a shared folder is not a shared subject.
      title: c.vaultPath.replace(/^.*\//, "").replace(/\.md$/, ""),
      tags: [],
      sourceIds: [],
      claimIds: [],
      createdAt: c.createdAt,
      updatedAt: c.createdAt,
      vaultPath: c.vaultPath,
      body,
      wordCount: body.split(/\s+/).length,
    });
  }
  return detectConflictPairs([...byPath.values()]);
}
