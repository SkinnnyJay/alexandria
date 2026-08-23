/**
 * Unit tests for the audit-trail read use cases: getSessionHistory,
 * listPatchDecisions, and listPageClaims.
 */
import { describe, it, expect, vi } from "vitest";
import { ok, err, appError } from "@alexandria/errors";
import {
  newClaimId,
  newDecisionId,
  newPageId,
  newPatchId,
  newSessionId,
} from "@alexandria/domain";
import type { Decision, Session, SessionEvent } from "@alexandria/contracts";
import type { VaultClaim } from "@alexandria/contracts";
import {
  getSessionHistory,
  listPatchDecisions,
  listPageClaims,
} from "./read-audit-trail.js";
import type {
  ClaimStorePort,
  DecisionStorePort,
  SessionStorePort,
} from "../ports.js";

const now = new Date().toISOString();

function makeSessionPort(
  overrides: Partial<SessionStorePort> = {},
): SessionStorePort {
  return {
    createSession: vi.fn(),
    getSession: vi.fn(),
    appendEvent: vi.fn(),
    getEvents: vi.fn(),
    recordUsage: vi.fn(),
    endSession: vi.fn(),
    ...overrides,
  };
}

function makeDecisionPort(
  overrides: Partial<DecisionStorePort> = {},
): DecisionStorePort {
  return {
    save: vi.fn(),
    get: vi.fn(),
    listByPatch: vi.fn(),
    ...overrides,
  };
}

function makeClaimPort(
  overrides: Partial<ClaimStorePort> = {},
): ClaimStorePort {
  return {
    upsert: vi.fn(),
    upsertMany: vi.fn(),
    get: vi.fn(),
    listByPage: vi.fn(),
    listAll: vi.fn(),
    deleteByPage: vi.fn(),
    ...overrides,
  };
}

describe("getSessionHistory", () => {
  const sessionId = newSessionId();

  function makeSession(): Session {
    return {
      id: sessionId,
      schemaVersion: 1,
      transport: "cli",
      startedAt: now,
      totalTokensUsed: 0,
      totalCostUsd: 0,
      metadata: {},
    };
  }

  function makeEvent(seq: number): SessionEvent {
    return {
      id: seq,
      sessionId,
      seq,
      occurredAt: now,
      payload: { kind: "tool-invoked", toolName: "intake", input: {} },
    };
  }

  it("returns the session together with its events", async () => {
    const session = makeSession();
    const events = [makeEvent(0), makeEvent(1)];
    const getSession = vi.fn(async () => ok(session));
    const getEvents = vi.fn(async () => ok(events));

    const r = await getSessionHistory(sessionId, {
      sessions: makeSessionPort({ getSession, getEvents }),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.session).toEqual(session);
    expect(r.value.events).toEqual(events);
    expect(getSession).toHaveBeenCalledWith(sessionId);
    expect(getEvents).toHaveBeenCalledWith(sessionId);
  });

  it("propagates a session lookup failure without reading events", async () => {
    const getEvents = vi.fn();

    const r = await getSessionHistory(sessionId, {
      sessions: makeSessionPort({
        getSession: async () =>
          err(appError("SESSION_NOT_FOUND", "no session")),
        getEvents,
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("SESSION_NOT_FOUND");
    expect(getEvents).not.toHaveBeenCalled();
  });

  it("propagates an event lookup failure", async () => {
    const r = await getSessionHistory(sessionId, {
      sessions: makeSessionPort({
        getSession: async () => ok(makeSession()),
        getEvents: async () =>
          err(appError("SESSION_STORE_UNAVAILABLE", "db locked")),
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("SESSION_STORE_UNAVAILABLE");
  });
});

describe("listPatchDecisions", () => {
  const patchId = newPatchId();

  it("returns the port's decisions unchanged", async () => {
    const decisions: Decision[] = [
      {
        id: newDecisionId(),
        schemaVersion: 1,
        patchId,
        outcome: "approved",
        actor: "human",
        reason: "looks right",
        decidedAt: now,
      },
    ];
    const listByPatch = vi.fn(async () => ok(decisions));

    const r = await listPatchDecisions(patchId, {
      decisions: makeDecisionPort({ listByPatch }),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual(decisions);
    expect(listByPatch).toHaveBeenCalledWith(patchId);
  });

  it("propagates a decision store failure", async () => {
    const r = await listPatchDecisions(patchId, {
      decisions: makeDecisionPort({
        listByPatch: async () => err(appError("INTERNAL_ERROR", "db locked")),
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("INTERNAL_ERROR");
  });
});

describe("listPageClaims", () => {
  const pageId = newPageId();

  it("returns the port's claims unchanged", async () => {
    const claims: VaultClaim[] = [
      {
        id: newClaimId(),
        schemaVersion: 1,
        pageId,
        vaultPath: "notes/alexandria.md",
        statement: "Git is the source of truth",
        polarity: "asserted",
        confidence: 0.9,
        createdAt: now,
      },
    ];
    const listByPage = vi.fn(async () => ok(claims));

    const r = await listPageClaims(pageId, {
      claims: makeClaimPort({ listByPage }),
    });

    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toEqual(claims);
    expect(listByPage).toHaveBeenCalledWith(pageId);
  });

  it("propagates a claim store failure", async () => {
    const r = await listPageClaims(pageId, {
      claims: makeClaimPort({
        listByPage: async () => err(appError("PAGE_NOT_FOUND", "no page")),
      }),
    });

    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe("PAGE_NOT_FOUND");
  });
});
