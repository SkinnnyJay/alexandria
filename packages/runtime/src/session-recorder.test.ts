/**
 * withSession unit tests against in-memory SQLite session store.
 */
import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { runMigrations, SqliteSessionStore } from "@alexandria/adapter-sqlite";
import { ok, err, appError } from "@alexandria/errors";
import { newPatchId, newSourceId } from "@alexandria/domain";
import type { SessionId } from "@alexandria/domain";
import { withSession } from "./session-recorder.js";

function makeStore(): SqliteSessionStore {
  const db = new Database(":memory:");
  runMigrations(db);
  return new SqliteSessionStore(db);
}

describe("withSession", () => {
  let sessions: SqliteSessionStore;

  beforeEach(() => {
    sessions = makeStore();
  });

  it("writes the expected event sequence for a successful tool call", async () => {
    let capturedSessionId: SessionId | undefined;
    const patchId = newPatchId();
    const sourceId = newSourceId();

    const result = await withSession(
      sessions,
      "cli",
      "intake",
      { uri: "/vault/notes.txt" },
      async (sessionId) => {
        capturedSessionId = sessionId;
        return ok({ id: patchId, targetPath: "pages/n.md", sourceIds: [sourceId] });
      },
      async (value, sessionId) => {
        await sessions.appendEvent(sessionId, {
          kind: "source-acquired",
          sourceId: value.sourceIds[0]!,
          uri: "/vault/notes.txt",
        });
        await sessions.appendEvent(sessionId, {
          kind: "patch-staged",
          patchId: value.id,
          targetPath: value.targetPath,
        });
      },
    );

    expect(result.ok).toBe(true);
    expect(capturedSessionId).toBeDefined();
    if (!result.ok || capturedSessionId === undefined) return;

    const events = await sessions.getEvents(capturedSessionId);
    expect(events.ok).toBe(true);
    if (!events.ok) return;

    const kinds = events.value.map((e) => e.payload.kind);
    expect(kinds).toEqual([
      "tool-invoked",
      "tool-result",
      "source-acquired",
      "patch-staged",
    ]);

    const session = await sessions.getSession(capturedSessionId);
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    expect(session.value.endedAt).toBeDefined();
    expect(session.value.transport).toBe("cli");
  });

  it("records error event on failure and still ends the session", async () => {
    let capturedSessionId: SessionId | undefined;

    const result = await withSession(
      sessions,
      "mcp",
      "search",
      { query: "x" },
      async (sessionId) => {
        capturedSessionId = sessionId;
        return err(appError("INTERNAL_ERROR", "boom"));
      },
    );

    expect(result.ok).toBe(false);
    expect(capturedSessionId).toBeDefined();
    if (capturedSessionId === undefined) return;

    const events = await sessions.getEvents(capturedSessionId);
    expect(events.ok).toBe(true);
    if (!events.ok) return;

    const kinds = events.value.map((e) => e.payload.kind);
    expect(kinds).toEqual(["tool-invoked", "error"]);

    const errEvent = events.value[1]?.payload;
    expect(errEvent?.kind).toBe("error");
    if (errEvent?.kind === "error") {
      expect(errEvent.code).toBe("INTERNAL_ERROR");
      expect(errEvent.message).toBe("boom");
    }

    const session = await sessions.getSession(capturedSessionId);
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    expect(session.value.endedAt).toBeDefined();
  });

  it("does not fail the user Result when onSuccess throws", async () => {
    const result = await withSession(
      sessions,
      "test",
      "answer",
      { question: "hi" },
      async () => ok({ answer: "hello" }),
      async () => {
        throw new Error("domain hook blew up");
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.answer).toBe("hello");
  });
});
