/**
 * Session-scoped tool wrapper: records tool-invoked / tool-result / error events
 * without failing the user-facing Result when logging fails.
 *
 * @packageDocumentation
 */
import type { SessionId } from "@alexandria/domain";
import { newSessionId } from "@alexandria/domain";
import type { Session, SessionEventKind } from "@alexandria/contracts";
import type { SessionStorePort } from "@alexandria/application";
import type { Result } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const logger = createLogger("session-recorder");

/** Cap serialized tool I/O stored in SQLite (PII/DoS guard). */
const MAX_SESSION_PAYLOAD_CHARS = 8_192;

/**
 * Bound session payloads: keep small values as-is; replace huge trees with a preview.
 */
export function sanitizeSessionPayload(value: unknown): unknown {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return null;
    if (serialized.length <= MAX_SESSION_PAYLOAD_CHARS) return value;
    return {
      truncated: true,
      originalChars: serialized.length,
      preview: serialized.slice(0, MAX_SESSION_PAYLOAD_CHARS),
    };
  } catch {
    const asString = String(value);
    return {
      truncated: true,
      preview: asString.slice(0, Math.min(asString.length, 500)),
    };
  }
}

async function softAppend(
  sessions: SessionStorePort,
  sessionId: SessionId,
  event: SessionEventKind,
): Promise<void> {
  try {
    const result = await sessions.appendEvent(sessionId, event);
    if (!result.ok) {
      logger.warn(
        { sessionId, kind: event.kind, error: result.error },
        "Failed to append session event",
      );
    }
  } catch (e) {
    logger.warn(
      { sessionId, kind: event.kind, err: e },
      "Failed to append session event",
    );
  }
}

async function softEnd(
  sessions: SessionStorePort,
  sessionId: SessionId,
): Promise<void> {
  try {
    const result = await sessions.endSession(sessionId);
    if (!result.ok) {
      logger.warn({ sessionId, error: result.error }, "Failed to end session");
    }
  } catch (e) {
    logger.warn({ sessionId, err: e }, "Failed to end session");
  }
}

/**
 * Create a session, record tool lifecycle events, run `fn`, then end the session.
 * Session logging failures are warned and ignored; `fn`'s Result is always returned.
 */
export async function withSession<T>(
  sessions: SessionStorePort,
  transport: Session["transport"],
  toolName: string,
  input: unknown,
  fn: (sessionId: SessionId) => Promise<Result<T>>,
  onSuccess?: (value: T, sessionId: SessionId) => Promise<void> | void,
): Promise<Result<T>> {
  let sessionId: SessionId;
  let logging = false;

  try {
    const created = await sessions.createSession(transport);
    if (created.ok) {
      sessionId = created.value.id;
      logging = true;
    } else {
      logger.warn(
        { error: created.error, toolName },
        "createSession failed; continuing without session log",
      );
      sessionId = newSessionId();
    }
  } catch (e) {
    logger.warn(
      { err: e, toolName },
      "createSession threw; continuing without session log",
    );
    sessionId = newSessionId();
  }

  if (logging) {
    await softAppend(sessions, sessionId, {
      kind: "tool-invoked",
      toolName,
      input: sanitizeSessionPayload(input),
    });
  }

  const startedAt = Date.now();
  let result: Result<T>;
  try {
    result = await fn(sessionId);
  } catch (thrown) {
    if (logging) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      await softAppend(sessions, sessionId, {
        kind: "error",
        code: "INTERNAL_ERROR",
        message,
      });
      await softEnd(sessions, sessionId);
    }
    throw thrown;
  }

  if (logging) {
    if (result.ok) {
      await softAppend(sessions, sessionId, {
        kind: "tool-result",
        toolName,
        output: sanitizeSessionPayload(result.value),
        durationMs: Date.now() - startedAt,
      });
      if (onSuccess !== undefined) {
        try {
          await onSuccess(result.value, sessionId);
        } catch (e) {
          logger.warn(
            { sessionId, toolName, err: e },
            "onSuccess domain-event hook failed",
          );
        }
      }
    } else {
      await softAppend(sessions, sessionId, {
        kind: "error",
        code: result.error.code,
        message: result.error.message,
      });
    }
    await softEnd(sessions, sessionId);
  }

  return result;
}
