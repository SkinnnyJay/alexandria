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
import { meterUsage, meterEmbedding } from "./usage-context.js";
import { SpendLedger } from "@alexandria/adapter-llm";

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
        return ok({
          id: patchId,
          targetPath: "pages/n.md",
          sourceIds: [sourceId],
        });
      },
      async (value, sessionId) => {
        await sessions.appendEvent(sessionId, {
          kind: "source-acquired",
          sourceId: value.sourceIds[0] ?? sourceId,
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

describe("per-session LLM usage accounting", () => {
  /** A stub LlmPort that always reports the same usage. */
  function stubLlm(inputTokens: number, outputTokens: number, costUsd: number) {
    return meterUsage({
      complete: async () =>
        ok({
          content: "ok",
          model: "stub",
          truncated: false,
          usage: {
            inputTokens,
            outputTokens,
            estimatedCostUsd: costUsd,
          },
        }),
    });
  }

  const REQUEST = {
    model: "stub",
    messages: [{ role: "user" as const, content: "hi" }],
    maxTokens: 10,
    temperature: 0,
  };

  it("charges a tool call's completions to its own session", async () => {
    const sessions = makeStore();
    const llm = stubLlm(100, 40, 0.002);

    let id: SessionId | undefined;
    await withSession(sessions, "cli", "answer", {}, async (sessionId) => {
      id = sessionId;
      await llm.complete(REQUEST);
      await llm.complete(REQUEST);
      return ok(null);
    });

    expect(id).toBeDefined();
    if (id === undefined) return;
    const session = await sessions.getSession(id);
    expect(session.ok).toBe(true);
    if (!session.ok) return;
    expect(session.value.totalTokensUsed).toBe(280);
    expect(session.value.totalCostUsd).toBeCloseTo(0.004, 6);
  });

  it("does not charge one session for a concurrent session's spend", async () => {
    const sessions = makeStore();
    const cheap = stubLlm(10, 10, 0.001);
    const dear = stubLlm(500, 500, 0.5);

    let cheapId: SessionId | undefined;
    let dearId: SessionId | undefined;

    await Promise.all([
      withSession(sessions, "api", "cheap", {}, async (sessionId) => {
        cheapId = sessionId;
        await new Promise((r) => setTimeout(r, 5));
        await cheap.complete(REQUEST);
        return ok(null);
      }),
      withSession(sessions, "api", "dear", {}, async (sessionId) => {
        dearId = sessionId;
        await dear.complete(REQUEST);
        await new Promise((r) => setTimeout(r, 10));
        return ok(null);
      }),
    ]);

    if (cheapId === undefined || dearId === undefined)
      throw new Error("no ids");
    const cheapSession = await sessions.getSession(cheapId);
    const dearSession = await sessions.getSession(dearId);
    if (!cheapSession.ok || !dearSession.ok) throw new Error("missing session");

    expect(cheapSession.value.totalTokensUsed).toBe(20);
    expect(cheapSession.value.totalCostUsd).toBeCloseTo(0.001, 6);
    expect(dearSession.value.totalTokensUsed).toBe(1000);
    expect(dearSession.value.totalCostUsd).toBeCloseTo(0.5, 6);
  });

  it("leaves the totals at zero when nothing calls the model", async () => {
    const sessions = makeStore();
    let id: SessionId | undefined;
    await withSession(sessions, "cli", "search", {}, async (sessionId) => {
      id = sessionId;
      return ok(null);
    });
    if (id === undefined) throw new Error("no id");
    const session = await sessions.getSession(id);
    if (!session.ok) throw new Error("missing session");
    expect(session.value.totalTokensUsed).toBe(0);
    expect(session.value.totalCostUsd).toBe(0);
  });
});

describe("usage accounting when the tool call throws", () => {
  it("still charges the session for what was already spent", async () => {
    const sessions = makeStore();
    const llm = meterUsage({
      complete: async () =>
        ok({
          content: "ok",
          model: "stub",
          truncated: false,
          usage: {
            inputTokens: 200,
            outputTokens: 100,
            estimatedCostUsd: 0.03,
          },
        }),
    });

    let id: SessionId | undefined;
    await expect(
      withSession(sessions, "mcp", "intake", {}, async (sessionId) => {
        id = sessionId;
        await llm.complete({
          model: "stub",
          messages: [{ role: "user" as const, content: "hi" }],
          maxTokens: 10,
          temperature: 0,
        });
        // The store blows up after the model was already paid for.
        throw new Error("SQLITE_BUSY");
      }),
    ).rejects.toThrow("SQLITE_BUSY");

    if (id === undefined) throw new Error("no session id");
    const session = await sessions.getSession(id);
    if (!session.ok) throw new Error("missing session");
    expect(session.value.totalTokensUsed).toBe(300);
    expect(session.value.totalCostUsd).toBeCloseTo(0.03, 6);
  });
});

describe("embedding spend", () => {
  function stubEmbedder(tokens: number | undefined) {
    return {
      dimensions: 4,
      model: "stub-embed",
      algorithm: "stub",
      embed: async (texts: string[]) =>
        ok({
          vectors: texts.map(() => [0, 0, 0, 1]),
          ...(tokens !== undefined ? { tokens } : {}),
        }),
    };
  }

  it("charges the session for embedding tokens", async () => {
    const sessions = makeStore();
    const embedder = meterEmbedding(stubEmbedder(5_000), {
      costPerMillionTokens: 20,
    });

    let id: SessionId | undefined;
    await withSession(sessions, "cli", "index:rebuild", {}, async (sid) => {
      id = sid;
      await embedder.embed(["a"]);
      await embedder.embed(["b"]);
      return ok(null);
    });

    if (id === undefined) throw new Error("no session id");
    const session = await sessions.getSession(id);
    if (!session.ok) throw new Error("missing session");
    expect(session.value.totalTokensUsed).toBe(10_000);
    expect(session.value.totalCostUsd).toBeCloseTo(0.2, 6);
  });

  it("counts tokens but no cost when no price is configured", async () => {
    const sessions = makeStore();
    const embedder = meterEmbedding(stubEmbedder(1_000));

    let id: SessionId | undefined;
    await withSession(sessions, "cli", "index:rebuild", {}, async (sid) => {
      id = sid;
      await embedder.embed(["a"]);
      return ok(null);
    });

    if (id === undefined) throw new Error("no session id");
    const session = await sessions.getSession(id);
    if (!session.ok) throw new Error("missing session");
    // Guessing the provider's price would put a wrong number in the audit
    // trail; reporting the tokens and no dollars is the honest option.
    expect(session.value.totalTokensUsed).toBe(1_000);
    expect(session.value.totalCostUsd).toBe(0);
  });

  it("draws down the same cap as completions", async () => {
    const ledger = new SpendLedger(1);
    const embedder = meterEmbedding(stubEmbedder(1_000_000), {
      ledger,
      costPerMillionTokens: 0.6,
    });

    // A completion has already spent most of the budget.
    ledger.charge(0.5);
    expect((await embedder.embed(["a"])).ok).toBe(true);
    expect(ledger.spent).toBeCloseTo(1.1, 6);

    // Now the shared cap is exhausted, so the next embed is refused rather
    // than billing past `llm.budgetUsd`.
    const refused = await embedder.embed(["b"]);
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.error.code).toBe("LLM_BUDGET_EXCEEDED");
  });

  it("never blocks an unpriced embedder on an exhausted cap", async () => {
    const ledger = new SpendLedger(1);
    ledger.charge(5);
    // A free/local embedder cannot move the ledger, so stranding the vault
    // because completions ran out would be wrong.
    const embedder = meterEmbedding(stubEmbedder(undefined), { ledger });
    expect((await embedder.embed(["a"])).ok).toBe(true);
  });
});
