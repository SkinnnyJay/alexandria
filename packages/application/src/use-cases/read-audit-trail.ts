/**
 * Audit-trail read paths: session history, patch decisions, page claims.
 *
 * Alexandria records sessions, session events, decisions, and claims as it
 * works; these use cases are the only supported way to read them back.
 *
 * @packageDocumentation
 */
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type {
  Decision,
  Session,
  SessionEvent,
  VaultClaim,
} from "@alexandria/contracts";
import type { PageId, PatchId, SessionId } from "@alexandria/domain";
import type {
  ClaimStorePort,
  DecisionStorePort,
  SessionStorePort,
} from "../ports.js";

export interface SessionHistory {
  session: Session;
  /** Events in store order (ascending `seq`). */
  events: SessionEvent[];
}

export async function getSessionHistory(
  sessionId: SessionId,
  ports: { sessions: SessionStorePort },
): Promise<Result<SessionHistory>> {
  const session = await ports.sessions.getSession(sessionId);
  if (!session.ok) return session;

  const events = await ports.sessions.getEvents(sessionId);
  if (!events.ok) return events;

  return ok({ session: session.value, events: events.value });
}

export async function listPatchDecisions(
  patchId: PatchId,
  ports: { decisions: DecisionStorePort },
): Promise<Result<Decision[]>> {
  return ports.decisions.listByPatch(patchId);
}

export async function listPageClaims(
  pageId: PageId,
  ports: { claims: ClaimStorePort },
): Promise<Result<VaultClaim[]>> {
  return ports.claims.listByPage(pageId);
}
