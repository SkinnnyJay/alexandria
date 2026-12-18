import { beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import {
  newClaimId,
  newDecisionId,
  newPageId,
  newPatchId,
} from "@alexandria/domain";
import { runMigrations } from "./db.js";
import { SqliteClaimStore } from "./claim-store.js";
import { SqliteDecisionStore } from "./decision-store.js";
import { SqlitePatchStore } from "./patch-store.js";

function isoNow(): string {
  return new Date().toISOString();
}

describe("SQLite record stores", () => {
  let claims: SqliteClaimStore;
  let decisions: SqliteDecisionStore;
  let patches: SqlitePatchStore;

  beforeEach(() => {
    const db = new Database(":memory:");
    runMigrations(db);
    claims = new SqliteClaimStore(db);
    decisions = new SqliteDecisionStore(db);
    patches = new SqlitePatchStore(db);
  });

  it("round-trips patches, preserves optional fields, and updates only allowed state fields", async () => {
    const id = newPatchId();
    const createdAt = isoNow();
    const saved = await patches.savePatch({
      id,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPageId: newPageId(),
      targetPath: "concepts/persisted.md",
      proposedContent: "# Persisted",
      rationale: "Test durable patch storage",
      sourceIds: [],
      claimIds: [],
      createdAt,
      updatedAt: createdAt,
    });

    expect(saved).toMatchObject({ ok: true });
    const updated = await patches.updatePatchState(id, "committed", {
      commitSha: "a".repeat(40),
      proposedContent: "# Updated",
    });

    expect(updated).toMatchObject({ ok: true });
    if (!updated.ok) return;
    expect(updated.value).toMatchObject({
      id,
      state: "committed",
      commitSha: "a".repeat(40),
      proposedContent: "# Updated",
    });
    expect(updated.value.targetPageId).toBeDefined();

    const committed = await patches.listPatchesByState("committed");
    expect(committed).toMatchObject({ ok: true });
    if (!committed.ok) return;
    expect(committed.value.map((patch) => patch.id)).toEqual([id]);
  });

  it("does not move a patch out of a terminal state", async () => {
    const id = newPatchId();
    const createdAt = isoNow();
    await patches.savePatch({
      id,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "concepts/final.md",
      proposedContent: "# Final",
      rationale: "Terminal states are final",
      sourceIds: [],
      claimIds: [],
      createdAt,
      updatedAt: createdAt,
    });
    await patches.updatePatchState(id, "rejected", { rejectionReason: "no" });

    const late = await patches.updatePatchState(id, "committed");
    expect(late.ok).toBe(false);
    const stored = await patches.getPatch(id);
    expect(stored.ok && stored.value.state).toBe("rejected");
  });

  it("applies a state change only from the expected state", async () => {
    const id = newPatchId();
    const createdAt = new Date().toISOString();
    await patches.savePatch({
      id,
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "concepts/cas.md",
      proposedContent: "# Cas",
      rationale: "Compare and swap",
      sourceIds: [],
      claimIds: [],
      createdAt,
      updatedAt: createdAt,
    });

    const stale = await patches.updatePatchState(
      id,
      "approved",
      undefined,
      "approved",
    );
    expect(stale.ok).toBe(false);
    const fresh = await patches.updatePatchState(
      id,
      "approved",
      undefined,
      "staged",
    );
    expect(fresh.ok && fresh.value.state).toBe("approved");
  });

  it("reports missing patch IDs without performing a partial update", async () => {
    const missing = await patches.updatePatchState(newPatchId(), "approved");
    expect(missing.ok).toBe(false);
    if (missing.ok) return;
    expect(missing.error.message).toContain("not found");
  });

  it("persists decision audit metadata and returns decisions in chronological order", async () => {
    const patchId = newPatchId();
    const first = await decisions.save({
      id: newDecisionId(),
      schemaVersion: 1,
      patchId,
      outcome: "approved",
      actor: "policy",
      reason: "Policy allowed it",
      policyRule: "allow-known-source",
      decidedAt: "2026-01-01T00:00:00.000Z",
    });
    const secondId = newDecisionId();
    const second = await decisions.save({
      id: secondId,
      schemaVersion: 1,
      patchId,
      outcome: "rejected",
      actor: "human",
      reason: "Need more context",
      decidedAt: "2026-01-02T00:00:00.000Z",
    });

    expect(first).toMatchObject({ ok: true });
    expect(second).toMatchObject({ ok: true });
    const listed = await decisions.listByPatch(patchId);
    expect(listed).toMatchObject({ ok: true });
    if (!listed.ok) return;
    expect(listed.value.map((decision) => decision.id)).toEqual([
      first.ok ? first.value.id : "",
      secondId,
    ]);
    expect(listed.value[0]?.policyRule).toBe("allow-known-source");
    expect(listed.value[1]?.sessionId).toBeUndefined();
  });

  it("upserts page claims and deletes exactly one page's claims", async () => {
    const pageId = newPageId();
    const otherPageId = newPageId();
    const claimId = newClaimId();
    const claim = {
      id: claimId,
      schemaVersion: 1 as const,
      pageId,
      vaultPath: "concepts/claim.md",
      statement: "SQLite persists claims",
      polarity: "asserted" as const,
      confidence: 0.8,
      createdAt: isoNow(),
    };
    const other = {
      ...claim,
      id: newClaimId(),
      pageId: otherPageId,
      vaultPath: "concepts/other.md",
    };

    expect(await claims.upsert(claim)).toMatchObject({ ok: true });
    expect(await claims.upsert({ ...claim, confidence: 0.9 })).toMatchObject({
      ok: true,
    });
    expect(await claims.upsert(other)).toMatchObject({ ok: true });

    const stored = await claims.get(claimId);
    expect(stored).toMatchObject({ ok: true });
    if (!stored.ok) return;
    expect(stored.value.confidence).toBe(0.9);

    expect(await claims.deleteByPage(pageId)).toMatchObject({ ok: true });
    expect(await claims.listByPage(pageId)).toMatchObject({
      ok: true,
      value: [],
    });
    const all = await claims.listAll();
    expect(all).toMatchObject({ ok: true });
    if (!all.ok) return;
    expect(all.value.map((item) => item.id)).toEqual([other.id]);
  });
});

describe("bulk claim writes", () => {
  let claims: SqliteClaimStore;

  beforeEach(() => {
    const db = new Database(":memory:");
    runMigrations(db);
    claims = new SqliteClaimStore(db);
  });

  const claim = (n: number, pageId: string) => ({
    id: `clm_01AAAAAAAAAAAAAAAAAAAA${String(n).padStart(4, "0")}`,
    schemaVersion: 1 as const,
    pageId,
    vaultPath: "pages/bulk.md",
    statement: `A statement about gauge number ${n}.`,
    polarity: "asserted" as const,
    confidence: 0.5,
    createdAt: "2026-01-01T00:00:00.000Z",
  });

  it("writes every claim and reports the count", async () => {
    const pageId = newPageId();
    const batch = Array.from({ length: 250 }, (_, i) => claim(i, pageId));

    const result = await claims.upsertMany(batch);
    expect(result).toMatchObject({ ok: true, value: { upserted: 250 } });

    const listed = await claims.listByPage(pageId);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value).toHaveLength(250);
  });

  it("replaces on conflict rather than failing the batch", async () => {
    const pageId = newPageId();
    await claims.upsertMany([claim(1, pageId)]);
    await claims.upsertMany([
      { ...claim(1, pageId), statement: "Revised statement." },
    ]);

    const listed = await claims.listByPage(pageId);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value).toHaveLength(1);
    expect(listed.value[0]?.statement).toBe("Revised statement.");
  });

  it("writes nothing when one row in the batch is bad", async () => {
    const pageId = newPageId();
    const batch = [
      claim(1, pageId),
      claim(2, pageId),
      { ...claim(3, pageId), pageId: null as unknown as string },
    ];

    const result = await claims.upsertMany(batch);
    expect(result.ok).toBe(false);

    const listed = await claims.listByPage(pageId);
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.value).toHaveLength(0);
  });

  it("accepts an empty batch", async () => {
    const result = await claims.upsertMany([]);
    expect(result).toMatchObject({ ok: true, value: { upserted: 0 } });
  });
});

describe("upgrading a database created before this schema", () => {
  function legacyDb(): Database.Database {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE patches (
      id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, state TEXT NOT NULL,
      phase TEXT NOT NULL, op TEXT NOT NULL, target_path TEXT NOT NULL,
      proposed_content TEXT NOT NULL, diff TEXT NOT NULL DEFAULT '',
      rationale TEXT NOT NULL, source_ids TEXT NOT NULL DEFAULT '[]',
      claim_ids TEXT NOT NULL DEFAULT '[]', workflow_run_id TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, commit_sha TEXT,
      rejection_reason TEXT, target_page_id TEXT,
      staging_path TEXT, content_hash TEXT, staged_at TEXT
    );`);
    return db;
  }

  it("adds base_content_hash instead of failing every write", async () => {
    const db = legacyDb();
    runMigrations(db);

    const store = new SqlitePatchStore(db);
    const saved = await store.savePatch({
      id: newPatchId(),
      schemaVersion: 1,
      op: "create",
      state: "staged",
      phase: "compile",
      targetPath: "pages/x.md",
      proposedContent: "---\n---\nbody",
      baseContentHash: "a".repeat(64),
      rationale: "r",
      sourceIds: [],
      claimIds: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.baseContentHash).toBe("a".repeat(64));
  });

  it("preserves rows that were already there", async () => {
    const db = legacyDb();
    const id = newPatchId();
    db.prepare(
      `INSERT INTO patches (id, schema_version, state, phase, op, target_path,
        proposed_content, rationale, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      1,
      "staged",
      "compile",
      "create",
      "pages/old.md",
      "---\n---\nold",
      "from before the upgrade",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    );

    runMigrations(db);

    const read = await new SqlitePatchStore(db).getPatch(id);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.rationale).toBe("from before the upgrade");
    expect(read.value.baseContentHash).toBeUndefined();
  });

  it("is idempotent across repeated opens", () => {
    const db = legacyDb();
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
  });
});
