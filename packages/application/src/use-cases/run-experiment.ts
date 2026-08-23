/**
 * runExperiment: execute a LabWiki-style research run and stage the wiki patch.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { KnowledgePatch, ResearchRun } from "@alexandria/contracts";
import type {
  PatchStorePort,
  ResearchPort,
  ResearchExperimentInput,
} from "../ports.js";

export interface RunExperimentPorts {
  research: ResearchPort;
  patches: PatchStorePort;
}

export async function runExperiment(
  input: ResearchExperimentInput,
  ports: RunExperimentPorts,
): Promise<Result<{ run: ResearchRun; patch: KnowledgePatch }>> {
  const result = await ports.research.runExperiment(input);
  if (!result.ok) return result;

  const saved = await ports.patches.savePatch(result.value.patch);
  if (!saved.ok) return saved;

  return {
    ok: true,
    value: { run: result.value.run, patch: saved.value },
  };
}
