import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { runMigrations } from "./db.js";
import { SqliteSessionStore } from "./session-store.js";

function makeStore() {
  const db = new Database(":memory:");
  runMigrations(db);
  return new SqliteSessionStore(db);
}

describe("SqliteSessionStore", () => {
  let store: SqliteSessionStore;

  beforeEach(() => {
    store = makeStore();
  });

  it("creates a session and retrieves it", async () => {
    const result = await store.createSession("test");
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const { id } = result.value;
    expect(result.value.transport).toBe("test");
    expect(result.value.schemaVersion).toBe(1);

    const got = await store.getSession(id);
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    expect(got.value.id).toBe(id);
  });

  it("appends events and retrieves them in order", async () => {
    const created = await store.createSession("test");
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const sessionId = created.value.id;

    const e1 = await store.appendEvent(sessionId, {
      kind: "tool-invoked",
      toolName: "search",
      input: { query: "hello" },
    });
    const e2 = await store.appendEvent(sessionId, {
      kind: "tool-result",
      toolName: "search",
      output: { hits: 0 },
      durationMs: 3,
    });

    expect(e1.ok).toBe(true);
    expect(e2.ok).toBe(true);

    const events = await store.getEvents(sessionId);
    expect(events.ok).toBe(true);
    if (!events.ok) return;

    expect(events.value).toHaveLength(2);
    expect(events.value[0]?.seq).toBe(0);
    expect(events.value[1]?.seq).toBe(1);
    expect(events.value[0]?.payload).toMatchObject({
      kind: "tool-invoked",
      toolName: "search",
    });
  });

  it("ends session and updates endedAt", async () => {
    const created = await store.createSession("cli");
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const { id } = created.value;
    expect(created.value.endedAt).toBeUndefined();

    const ended = await store.endSession(id);
    expect(ended.ok).toBe(true);
    if (!ended.ok) return;
    expect(ended.value.endedAt).toBeDefined();
    expect(typeof ended.value.endedAt).toBe("string");
  });

  it("returns SESSION_NOT_FOUND for non-existent session", async () => {
    const result = await store.getSession(
      "ses_01JXXXXXXXXXXXXXXXXXXXXXXXXX" as Parameters<
        typeof store.getSession
      >[0],
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SESSION_NOT_FOUND");
  });

  it("returns SESSION_NOT_FOUND when appending event to missing session", async () => {
    const result = await store.appendEvent(
      "ses_01JXXXXXXXXXXXXXXXXXXXXXXXXX" as Parameters<
        typeof store.appendEvent
      >[0],
      { kind: "error", code: "INTERNAL_ERROR", message: "test" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SESSION_NOT_FOUND");
  });
});
