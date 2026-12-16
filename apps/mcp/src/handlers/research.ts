import { runExperiment } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import { errorContent, jsonResult } from "../results.js";
import { ResearchInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

export async function handleResearch({ container, name, rawArgs }: ToolCall) {
  const input = ResearchInput.parse(rawArgs);
  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    runExperiment(
      {
        name: input.name,
        description: input.description,
        image: input.image,
        ...(input.env !== undefined ? { env: input.env } : {}),
        ...(input.volumes !== undefined ? { volumes: input.volumes } : {}),
        ...(input.timeoutMs !== undefined
          ? { timeoutMs: input.timeoutMs }
          : {}),
      },
      { research: container.research, patches: container.patches },
    ),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({
    runId: r.value.run.id,
    status: r.value.run.status,
    metricsCount: r.value.run.metrics.length,
    metrics: r.value.run.metrics,
    wikiPatchId: r.value.patch.id,
  });
}
