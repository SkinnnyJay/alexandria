import { describe, it, expect, beforeEach } from "vitest";
import { openDb, runMigrations } from "./db.js";
import type { DB } from "./db.js";
import { SqliteSourceStore } from "./source-store.js";
import { newSourceId, newSourceRevisionId } from "@alexandria/domain";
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
  let db: DB;

  beforeEach(() => {
    db = openDb(":memory:");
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

  it("keeps the original source identity when the same URI is upserted again", async () => {
    const original = makeSource("file:///tmp/revisable.txt");
    expect((await store.upsertSource(original)).ok).toBe(true);
    expect(
      (await store.putRevision(makeRevision(original.id, "first version"))).ok,
    ).toBe(true);

    const replacement = {
      ...makeSource("file:///tmp/revisable.txt"),
      title: "Updated title",
    };
    const updated = await store.upsertSource(replacement);

    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.value.id).toBe(original.id);
    expect(updated.value.title).toBe("Updated title");
    expect(
      (
        await store.putRevision(
          makeRevision(updated.value.id, "second version"),
        )
      ).ok,
    ).toBe(true);
  });

  it("stores identical bodies once while retaining revisions for both sources", async () => {
    const first = makeSource("file:///tmp/first.txt");
    const second = makeSource("file:///tmp/second.txt");
    expect((await store.upsertSource(first)).ok).toBe(true);
    expect((await store.upsertSource(second)).ok).toBe(true);

    const text = "same canonical source body";
    const firstRevision = makeRevision(first.id, text);
    const secondRevision = makeRevision(second.id, text);
    expect((await store.putRevision(firstRevision)).ok).toBe(true);
    expect((await store.putRevision(secondRevision)).ok).toBe(true);

    const blobs = db
      .prepare<[], { count: number }>(
        "SELECT COUNT(*) AS count FROM content_blobs",
      )
      .get();
    const storedBodies = db
      .prepare<[], { count: number }>(
        "SELECT COUNT(*) AS count FROM source_revisions WHERE raw_text <> ''",
      )
      .get();
    expect(blobs?.count).toBe(1);
    expect(storedBodies?.count).toBe(0);

    const found = await store.findByContentHash(firstRevision.contentHash);
    expect(found).toMatchObject({ ok: true });
    if (found.ok) expect(found.value?.rawText).toBe(text);
  });

  it("migrates existing revision bodies into canonical blobs", async () => {
    const source = makeSource("file:///tmp/legacy.txt");
    expect((await store.upsertSource(source)).ok).toBe(true);
    const revision = makeRevision(source.id, "legacy source body");

    db.exec("DROP TABLE content_blobs");
    db.exec(
      "DELETE FROM schema_migrations WHERE name = 'canonical_content_blobs_v1'",
    );
    db.prepare(
      `INSERT INTO source_revisions
        (id, schema_version, source_id, raw_text, content_hash, byte_size, fetched_at, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      revision.id,
      revision.schemaVersion,
      revision.sourceId,
      revision.rawText,
      revision.contentHash,
      revision.byteSize,
      revision.fetchedAt,
      JSON.stringify(revision.metadata),
    );

    runMigrations(db);

    const completedMigration = db
      .prepare<[], { name: string }>(
        "SELECT name FROM schema_migrations WHERE name = 'canonical_content_blobs_v1'",
      )
      .get();
    expect(completedMigration?.name).toBe("canonical_content_blobs_v1");

    const storedRawText = db
      .prepare<[string], { raw_text: string }>(
        "SELECT raw_text FROM source_revisions WHERE id = ?",
      )
      .get(revision.id);
    expect(storedRawText?.raw_text).toBe("");

    const found = await store.findByContentHash(revision.contentHash);
    expect(found).toMatchObject({ ok: true });
    if (found.ok) expect(found.value?.rawText).toBe(revision.rawText);
  });

  it("reads sources back by id, URI and listing", async () => {
    const source = makeSource("file:///tmp/readable.txt");
    expect((await store.upsertSource(source)).ok).toBe(true);

    expect(await store.getSource(source.id)).toEqual({
      ok: true,
      value: source,
    });
    expect(await store.findSourceByUri(source.uri)).toEqual({
      ok: true,
      value: source,
    });
    expect(await store.listSources()).toEqual({ ok: true, value: [source] });
    expect(await store.findSourceByUri("file:///tmp/absent.txt")).toEqual({
      ok: true,
      value: undefined,
    });
    expect((await store.getSource(newSourceId())).ok).toBe(false);
  });
});
