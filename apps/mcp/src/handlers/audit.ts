import { getSessionHistory, listPatchDecisions } from "@alexandria/application";
import { PatchId } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import {
  errorContent,
  invalidPatchId,
  jsonResult,
  textError,
} from "../results.js";
import { AuditInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { JSON_INDENT, TRANSPORT } from "../tool-call.js";

async function patchDecisions(call: ToolCall, input: AuditInput, raw: string) {
  const { container, name } = call;
  const id = PatchId.safeParse(raw);
  if (!id.success) return invalidPatchId(raw);
  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    listPatchDecisions(id.data, { decisions: container.decisions }),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({ patchId: id.data, decisions: r.value }, JSON_INDENT);
}

async function sessionHistory(
  call: ToolCall,
  input: AuditInput,
  sessionId: string,
) {
  const { container, name } = call;
  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    getSessionHistory(sessionId, { sessions: container.sessions }),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult(
    { session: r.value.session, events: r.value.events },
    JSON_INDENT,
  );
}

export async function handleAudit(call: ToolCall) {
  const input = AuditInput.parse(call.rawArgs);
  if (input.patchId !== undefined) {
    return patchDecisions(call, input, input.patchId);
  }
  if (input.sessionId !== undefined) {
    return sessionHistory(call, input, input.sessionId);
  }
  return textError("Provide exactly one of sessionId or patchId");
}
