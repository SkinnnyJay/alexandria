/**
 * SQLite-backed implementation of SessionStorePort.
 *
 * @packageDocumentation
 */
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { newSessionId } from "@alexandria/domain";
import type { SessionId } from "@alexandria/domain";
import type {
  Session,
  SessionEvent,
  SessionEventKind,
} from "@alexandria/contracts";
import type { SessionStorePort } from "@alexandria/application";
import type { DB } from "./db.js";
import { operationFailed as sharedOperationFailed } from "./operation-failed.js";

interface SessionRow {
  id: string;
  schema_version: number;
  transport: string;
  started_at: string;
  ended_at: string | null;
  total_tokens_used: number;
  total_cost_usd: number;
  metadata: string;
}

interface SessionEventRow {
  id: number;
  session_id: string;
  seq: number;
  occurred_at: string;
  payload: string;
}

function rowToSession(row: SessionRow): Session {
  const base: Omit<Session, "endedAt"> = {
    id: row.id as SessionId,
    schemaVersion: 1,
    transport: row.transport as Session["transport"],
    startedAt: row.started_at,
    totalTokensUsed: row.total_tokens_used,
    totalCostUsd: row.total_cost_usd,
    metadata: JSON.parse(row.metadata) as Record<string, unknown>,
  };
  if (row.ended_at !== null) {
    return { ...base, endedAt: row.ended_at };
  }
  return base;
}

function rowToEvent(row: SessionEventRow): SessionEvent {
  return {
    id: row.id,
    sessionId: row.session_id as SessionId,
    seq: row.seq,
    occurredAt: row.occurred_at,
    payload: JSON.parse(row.payload) as SessionEventKind,
  };
}

const SELECT_SESSION = "SELECT * FROM sessions WHERE id = ?";
const SELECT_SESSION_ID = "SELECT id FROM sessions WHERE id = ?";

function storeError(message: string): Result<never> {
  return err(appError(ErrorCode.enum.SESSION_STORE_UNAVAILABLE, message));
}

function notFound(id: SessionId): Result<never> {
  return err(
    appError(ErrorCode.enum.SESSION_NOT_FOUND, `Session ${id} not found`),
  );
}

function operationFailed(operation: string, e: unknown): Result<never> {
  return sharedOperationFailed(
    `${operation} failed`,
    e,
    ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
  );
}

export class SqliteSessionStore implements SessionStorePort {
  constructor(private readonly db: DB) {}

  async createSession(
    transport: Session["transport"],
  ): Promise<Result<Session>> {
    try {
      const id = newSessionId();
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO sessions
            (id, schema_version, transport, started_at, total_tokens_used, total_cost_usd, metadata)
           VALUES (?, 1, ?, ?, 0, 0, '{}')`,
        )
        .run(id, transport, now);

      const row = this.db.prepare(SELECT_SESSION).get(id) as
        | SessionRow
        | undefined;

      if (row === undefined) {
        return storeError("Insert succeeded but row missing");
      }
      return ok(rowToSession(row));
    } catch (e) {
      return operationFailed("createSession", e);
    }
  }

  async getSession(id: SessionId): Promise<Result<Session>> {
    try {
      const row = this.db.prepare(SELECT_SESSION).get(id) as
        | SessionRow
        | undefined;

      if (row === undefined) {
        return notFound(id);
      }
      return ok(rowToSession(row));
    } catch (e) {
      return operationFailed("getSession", e);
    }
  }

  async appendEvent(
    sessionId: SessionId,
    event: SessionEventKind,
  ): Promise<Result<SessionEvent>> {
    try {
      const sessionRow = this.db.prepare(SELECT_SESSION_ID).get(sessionId) as
        | { id: string }
        | undefined;

      if (sessionRow === undefined) {
        return notFound(sessionId);
      }

      const countRow = this.db
        .prepare(
          "SELECT COUNT(*) as cnt FROM session_events WHERE session_id = ?",
        )
        .get(sessionId) as { cnt: number };

      const seq = countRow.cnt;
      const now = new Date().toISOString();

      const stmt = this.db.prepare(
        `INSERT INTO session_events (session_id, seq, occurred_at, payload)
         VALUES (?, ?, ?, ?)`,
      );
      const info = stmt.run(sessionId, seq, now, JSON.stringify(event));
      const insertedId = Number(info.lastInsertRowid);

      const row = this.db
        .prepare("SELECT * FROM session_events WHERE id = ?")
        .get(insertedId) as SessionEventRow | undefined;

      if (row === undefined) {
        return storeError("Event insert succeeded but row missing");
      }
      return ok(rowToEvent(row));
    } catch (e) {
      return operationFailed("appendEvent", e);
    }
  }

  async getEvents(sessionId: SessionId): Promise<Result<SessionEvent[]>> {
    try {
      const sessionRow = this.db.prepare(SELECT_SESSION_ID).get(sessionId) as
        | { id: string }
        | undefined;

      if (sessionRow === undefined) {
        return notFound(sessionId);
      }

      const rows = this.db
        .prepare(
          "SELECT * FROM session_events WHERE session_id = ? ORDER BY seq ASC",
        )
        .all(sessionId) as SessionEventRow[];

      return ok(rows.map(rowToEvent));
    } catch (e) {
      return operationFailed("getEvents", e);
    }
  }

  async recordUsage(
    id: SessionId,
    usage: { tokens: number; costUsd: number },
  ): Promise<Result<void>> {
    try {
      const result = this.db
        .prepare(
          "UPDATE sessions SET total_tokens_used = total_tokens_used + ?, " +
            "total_cost_usd = total_cost_usd + ? WHERE id = ?",
        )
        .run(
          Math.max(0, Math.trunc(usage.tokens)),
          Math.max(0, usage.costUsd),
          id,
        );

      if (result.changes === 0) {
        return notFound(id);
      }
      return ok(undefined);
    } catch (e) {
      return operationFailed("recordUsage", e);
    }
  }

  async endSession(id: SessionId): Promise<Result<Session>> {
    try {
      const existing = this.db.prepare(SELECT_SESSION_ID).get(id) as
        | { id: string }
        | undefined;

      if (existing === undefined) {
        return notFound(id);
      }

      const now = new Date().toISOString();
      this.db
        .prepare("UPDATE sessions SET ended_at = ? WHERE id = ?")
        .run(now, id);

      const row = this.db.prepare(SELECT_SESSION).get(id) as
        | SessionRow
        | undefined;

      if (row === undefined) {
        return storeError("Update succeeded but row missing");
      }
      return ok(rowToSession(row));
    } catch (e) {
      return operationFailed("endSession", e);
    }
  }
}
