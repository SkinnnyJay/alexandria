/**
 * Source store: upsert + revision persistence + content-hash dedup.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { openDb, runMigrations } from "./db.js";
import { SqliteSourceStore } from "./source-store.js";
import {
  newSourceId,
  newSourceRevisionId,
} from "@alexandria/domain";
import type { Source, SourceRevision } from "@alexandria/contracts";
import { createHash } from "node:crypto";

function makeSource(uri = "file:///tmp/a.txt"): Source {
  const now = new Date().toISOString();
  return {
    id: newSourceId(),
    schemaVersion: 1,
    kind: "file",
    uri,
    trust: "standard",
    tags: [],
    createdAt: now,
    updatedAt: now,
  };
}

function makeRevision(sourceId: Source["id"], text: string): SourceRevision {
  const hash = createHash("sha256").update(text).digest("hex");
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId,
    rawText: text,
    contentHash: hash,
    byteSize: Buffer.byteLength(text),
    fetchedAt: new Date().toISOString(),
    metadata: {},
  };
}

describe("SqliteSourceStore revisions", () => {
  let store: SqliteSourceStore;

  beforeEach(() => {
    const db = openDb(":memory:");
    runMigrations(db);
    store = new SqliteSourceStore(db);
  });

  it("putRevision after upsertSource; findByContentHash returns it", async () => {
    const source = makeSource();
    const upserted = await store.upsertSource(source);
    expect(upserted.ok).toBe(true);

    const revision = makeRevision(source.id, "hello alexandria");
    const put = await store.putRevision(revision);
    expect(put.ok).toBe(true);

    const found = await store.findByContentHash(revision.contentHash);
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value?.id).toBe(revision.id);
    expect(found.value?.rawText).toBe("hello alexandria");
  });

  it("putRevision before source exists fails (FK)", async () => {
    const orphan = makeRevision(newSourceId(), "orphan");
    const put = await store.putRevision(orphan);
    expect(put.ok).toBe(false);
  });

  it("findByContentHash returns undefined for unknown hash", async () => {
    const found = await store.findByContentHash("a".repeat(64));
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    expect(found.value).toBeUndefined();
  });
});
