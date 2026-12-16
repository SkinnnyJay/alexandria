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

      const row = this.db
        .prepare("SELECT * FROM sessions WHERE id = ?")
        .get(id) as SessionRow | undefined;

      if (row === undefined) {
        return err(
          appError(
            ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
            "Insert succeeded but row missing",
          ),
        );
      }
      return ok(rowToSession(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `createSession failed: ${msg}`,
        ),
      );
    }
  }

  async getSession(id: SessionId): Promise<Result<Session>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM sessions WHERE id = ?")
        .get(id) as SessionRow | undefined;

      if (row === undefined) {
        return err(
          appError(ErrorCode.enum.SESSION_NOT_FOUND, `Session ${id} not found`),
        );
      }
      return ok(rowToSession(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `getSession failed: ${msg}`,
        ),
      );
    }
  }

  async appendEvent(
    sessionId: SessionId,
    event: SessionEventKind,
  ): Promise<Result<SessionEvent>> {
    try {
      const sessionRow = this.db
        .prepare("SELECT id FROM sessions WHERE id = ?")
        .get(sessionId) as { id: string } | undefined;

      if (sessionRow === undefined) {
        return err(
          appError(
            ErrorCode.enum.SESSION_NOT_FOUND,
            `Session ${sessionId} not found`,
          ),
        );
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
        return err(
          appError(
            ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
            "Event insert succeeded but row missing",
          ),
        );
      }
      return ok(rowToEvent(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `appendEvent failed: ${msg}`,
        ),
      );
    }
  }

  async getEvents(sessionId: SessionId): Promise<Result<SessionEvent[]>> {
    try {
      const sessionRow = this.db
        .prepare("SELECT id FROM sessions WHERE id = ?")
        .get(sessionId) as { id: string } | undefined;

      if (sessionRow === undefined) {
        return err(
          appError(
            ErrorCode.enum.SESSION_NOT_FOUND,
            `Session ${sessionId} not found`,
          ),
        );
      }

      const rows = this.db
        .prepare(
          "SELECT * FROM session_events WHERE session_id = ? ORDER BY seq ASC",
        )
        .all(sessionId) as SessionEventRow[];

      return ok(rows.map(rowToEvent));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `getEvents failed: ${msg}`,
        ),
      );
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
        return err(
          appError(ErrorCode.enum.SESSION_NOT_FOUND, `Session ${id} not found`),
        );
      }
      return ok(undefined);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `recordUsage failed: ${msg}`,
        ),
      );
    }
  }

  async endSession(id: SessionId): Promise<Result<Session>> {
    try {
      const existing = this.db
        .prepare("SELECT id FROM sessions WHERE id = ?")
        .get(id) as { id: string } | undefined;

      if (existing === undefined) {
        return err(
          appError(ErrorCode.enum.SESSION_NOT_FOUND, `Session ${id} not found`),
        );
      }

      const now = new Date().toISOString();
      this.db
        .prepare("UPDATE sessions SET ended_at = ? WHERE id = ?")
        .run(now, id);

      const row = this.db
        .prepare("SELECT * FROM sessions WHERE id = ?")
        .get(id) as SessionRow | undefined;

      if (row === undefined) {
        return err(
          appError(
            ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
            "Update succeeded but row missing",
          ),
        );
      }
      return ok(rowToSession(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SESSION_STORE_UNAVAILABLE,
          `endSession failed: ${msg}`,
        ),
      );
    }
  }
}
