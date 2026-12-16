import { inferSourceKind, intakeSource } from "@alexandria/application";
import { SourceDescriptor } from "@alexandria/contracts";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { withSession } from "@alexandria/runtime";
import { errorContent, jsonResult } from "../results.js";
import { IntakeInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

function runIntake(
  container: AlexandriaContainer,
  descriptor: SourceDescriptor,
) {
  return intakeSource(descriptor, {
    intake: container.intake,
    compiler: container.compiler,
    sources: container.sources,
    patches: container.patches,
    approvalMode: container.config.approvalMode,
    writer: container.writer,
    vault: container.vault,
    search: container.search,
    decisions: container.decisions,
  });
}

export async function handleIntake({ container, name, rawArgs }: ToolCall) {
  const input = IntakeInput.parse(rawArgs);
  const descriptor = SourceDescriptor.parse({
    kind: inferSourceKind(input.uri),
    uri: input.uri,
    trust: input.trust,
    ...(input.title !== undefined ? { title: input.title } : {}),
  });

  const r = await withSession(
    container.sessions,
    TRANSPORT,
    name,
    input,
    () => runIntake(container, descriptor),
    async (patch, sessionId) => {
      const sourceId = patch.sourceIds[0];
      if (sourceId !== undefined) {
        await container.sessions.appendEvent(sessionId, {
          kind: "source-acquired",
          sourceId,
          uri: input.uri,
        });
      }
      await container.sessions.appendEvent(sessionId, {
        kind: "patch-staged",
        patchId: patch.id,
        targetPath: patch.targetPath,
      });
    },
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({
    patchId: r.value.id,
    path: r.value.targetPath,
    claims: r.value.claimIds.length,
    state: r.value.state,
  });
}
