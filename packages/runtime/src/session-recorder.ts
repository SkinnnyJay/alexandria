/**
 * Session-scoped tool wrapper: records tool-invoked / tool-result / error events
 * without failing the user-facing Result when logging fails.
 *
 * @packageDocumentation
 */
import { ErrorCode } from "@alexandria/errors";
import type { SessionId } from "@alexandria/domain";
import { newSessionId } from "@alexandria/domain";
import type { Session, SessionEventKind } from "@alexandria/contracts";
import type { SessionStorePort } from "@alexandria/application";
import type { Result } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";
import { runWithUsage } from "./usage-context.js";

const logger = createLogger("session-recorder");

const MAX_SESSION_PAYLOAD_CHARS = 8_192;
/** Preview length for a payload that could not be serialized. */
const UNSERIALIZABLE_PREVIEW_CHARS = 500;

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
      preview: asString.slice(
        0,
        Math.min(asString.length, UNSERIALIZABLE_PREVIEW_CHARS),
      ),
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

async function softRecordUsage(
  sessions: SessionStorePort,
  sessionId: SessionId,
  usage: { tokens: number; costUsd: number },
): Promise<void> {
  try {
    const result = await sessions.recordUsage(sessionId, usage);
    if (!result.ok) {
      logger.warn(
        { sessionId, error: result.error },
        "Failed to record session usage",
      );
    }
  } catch (e) {
    logger.warn({ sessionId, err: e }, "Failed to record session usage");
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

interface SessionLog {
  sessionId: SessionId;
  /** False when no session could be created; `sessionId` is then a stand-in. */
  logging: boolean;
}

async function openSession(
  sessions: SessionStorePort,
  transport: Session["transport"],
  toolName: string,
): Promise<SessionLog> {
  try {
    const created = await sessions.createSession(transport);
    if (created.ok) return { sessionId: created.value.id, logging: true };
    logger.warn(
      { error: created.error, toolName },
      "createSession failed; continuing without session log",
    );
  } catch (e) {
    logger.warn(
      { err: e, toolName },
      "createSession threw; continuing without session log",
    );
  }
  return { sessionId: newSessionId(), logging: false };
}

type Usage = Parameters<typeof softRecordUsage>[2];

async function closeSession(
  sessions: SessionStorePort,
  sessionId: SessionId,
  usage: Usage,
): Promise<void> {
  if (usage.tokens > 0 || usage.costUsd > 0) {
    await softRecordUsage(sessions, sessionId, usage);
  }
  await softEnd(sessions, sessionId);
}

/** Runs `fn`, filling `usage` with what it spent, even if it throws. */
function runMetered<T>(
  usage: Usage,
  fn: () => Promise<Result<T>>,
): Promise<Result<T>> {
  return runWithUsage(async (totals) => {
    try {
      return await fn();
    } finally {
      // Recorded in `finally`: money spent before a throw was still spent.
      usage.tokens = totals.tokens;
      usage.costUsd = totals.costUsd;
    }
  });
}

async function recordThrown(
  sessions: SessionStorePort,
  sessionId: SessionId,
  thrown: unknown,
): Promise<void> {
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  await softAppend(sessions, sessionId, {
    kind: "error",
    code: ErrorCode.enum.INTERNAL_ERROR,
    message,
  });
}

interface ToolOutcome<T> {
  sessions: SessionStorePort;
  sessionId: SessionId;
  toolName: string;
  result: Result<T>;
  startedAt: number;
  onSuccess:
    | ((value: T, sessionId: SessionId) => Promise<void> | void)
    | undefined;
}

async function recordOutcome<T>({
  sessions,
  sessionId,
  toolName,
  result,
  startedAt,
  onSuccess,
}: ToolOutcome<T>): Promise<void> {
  if (!result.ok) {
    await softAppend(sessions, sessionId, {
      kind: "error",
      code: result.error.code,
      message: result.error.message,
    });
    return;
  }
  await softAppend(sessions, sessionId, {
    kind: "tool-result",
    toolName,
    output: sanitizeSessionPayload(result.value),
    durationMs: Date.now() - startedAt,
  });
  if (onSuccess === undefined) return;
  try {
    await onSuccess(result.value, sessionId);
  } catch (e) {
    logger.warn(
      { sessionId, toolName, err: e },
      "onSuccess domain-event hook failed",
    );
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
  const { sessionId, logging } = await openSession(
    sessions,
    transport,
    toolName,
  );
  if (logging) {
    await softAppend(sessions, sessionId, {
      kind: "tool-invoked",
      toolName,
      input: sanitizeSessionPayload(input),
    });
  }

  const startedAt = Date.now();
  const usage = { tokens: 0, costUsd: 0 };
  let result: Result<T>;
  try {
    result = await runMetered(usage, () => fn(sessionId));
  } catch (thrown) {
    if (logging) {
      await recordThrown(sessions, sessionId, thrown);
      await closeSession(sessions, sessionId, usage);
    }
    throw thrown;
  }

  if (logging) {
    await recordOutcome({
      sessions,
      sessionId,
      toolName,
      result,
      startedAt,
      onSuccess,
    });
    await closeSession(sessions, sessionId, usage);
  }
  return result;
}
