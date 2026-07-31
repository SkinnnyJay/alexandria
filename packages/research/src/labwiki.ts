/**
 * LabWiki research workflow: runs a Docker experiment, extracts metrics,
 * and generates a wiki page summarizing the run.
 *
 * Docker I/O is injected via ResearchRunnerPort so this package never imports adapters.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type { ResearchRun, KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { newResearchRunId, newPatchId, newPageId } from "@alexandria/domain";
import { parseMetrics } from "./metric-parser.js";
import { serializePage } from "@alexandria/vault";
import type { KnowledgePage } from "@alexandria/contracts";

export interface DockerExecutionResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface DockerExecutionOptions {
  image: string;
  env?: string[];
  volumes?: string[];
  timeoutMs?: number;
}

/** Injected research runner — implemented by adapter-docker at the composition root. */
export interface ResearchRunnerPort {
  isAvailable(): Promise<boolean>;
  run(options: DockerExecutionOptions): Promise<Result<DockerExecutionResult>>;
}

export interface LabWikiRunOptions {
  name: string;
  description: string;
  image: string;
  config?: Record<string, unknown>;
  env?: string[];
  volumes?: string[];
  timeoutMs?: number;
}

export async function labWikiRun(
  options: LabWikiRunOptions,
  runner: ResearchRunnerPort,
): Promise<Result<{ run: ResearchRun; patch: KnowledgePatch }>> {
  const available = await runner.isAvailable();
  if (!available) {
    return err(appError("DOCKER_NOT_AVAILABLE", "Docker is not available in PATH"));
  }

  const runId = newResearchRunId();
  const startedAt = new Date().toISOString();

  const dockerResult = await runner.run({
    image: options.image,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.volumes !== undefined ? { volumes: options.volumes } : {}),
  });
  const finishedAt = new Date().toISOString();

  if (!dockerResult.ok) {
    return err(dockerResult.error);
  }

  const { exitCode, stdout, stderr, durationMs } = dockerResult.value;
  const combinedOutput = `${stdout}\n${stderr}`;
  const metrics = parseMetrics(combinedOutput);

  const run: ResearchRun = {
    id: runId,
    schemaVersion: 1,
    name: options.name,
    description: options.description,
    status: exitCode === 0 ? "succeeded" : "failed",
    runner: options.image,
    config: options.config ?? {},
    metrics,
    logs: combinedOutput.slice(0, 64 * 1024),
    startedAt,
    finishedAt,
    exitCode,
  };

  const wikiPath = `runs/${runId}.md`;
  const pageId = newPageId();
  const metricsTable = metrics.length > 0
    ? `\n\n## Metrics\n\n| Metric | Value | Step |\n|--------|-------|------|\n` +
      metrics.map((m) => `| ${m.name} | ${m.value}${m.unit ? " " + m.unit : ""} | ${m.step ?? "-"} |`).join("\n")
    : "";

  const body = `# ${options.name}

${options.description}

**Status:** ${run.status}  
**Image:** \`${options.image}\`  
**Duration:** ${(durationMs / 1000).toFixed(1)}s  
**Exit Code:** ${exitCode}
${metricsTable}

## Logs

\`\`\`
${run.logs.slice(0, 4096)}
\`\`\`
`;

  const page: KnowledgePage = {
    id: pageId,
    schemaVersion: 1,
    kind: "run",
    status: "published",
    title: options.name,
    tags: ["research", "run"],
    sourceIds: [],
    claimIds: [],
    createdAt: startedAt,
    updatedAt: finishedAt,
    vaultPath: wikiPath,
    body,
    wordCount: body.trim().split(/\s+/).filter(Boolean).length,
  };

  const patch = KnowledgePatchSchema.parse({
    id: newPatchId(),
    schemaVersion: 1,
    op: "create",
    state: "staged",
    phase: "research",
    targetPath: wikiPath,
    proposedContent: serializePage(page),
    rationale: `Auto-generated wiki page for research run: ${options.name}`,
    createdAt: startedAt,
    updatedAt: finishedAt,
  });

  return ok({ run, patch });
}
