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

/**
 * What actually happened to the experiment container.
 *
 * Mirrors `DockerRunOutcome` in `@alexandria/adapter-docker`. A `Result` error
 * from the port now means "no outcome could be produced at all"; a container
 * that timed out or never started is still an outcome, so its partial work is
 * recorded rather than discarded.
 */
export type DockerExecutionResult =
  | {
      kind: "exited";
      exitCode: number;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | {
      kind: "timedOut";
      timeoutMs: number;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | { kind: "startFailed"; reason: string; durationMs: number };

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
    return err(
      appError("DOCKER_NOT_AVAILABLE", "Docker is not available in PATH"),
    );
  }

  const runId = newResearchRunId();
  const startedAt = new Date().toISOString();

  const dockerResult = await runner.run({
    image: options.image,
    ...(options.timeoutMs !== undefined
      ? { timeoutMs: options.timeoutMs }
      : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.volumes !== undefined ? { volumes: options.volumes } : {}),
  });
  const finishedAt = new Date().toISOString();

  if (!dockerResult.ok) {
    return err(dockerResult.error);
  }

  const outcome = dockerResult.value;

  let status: ResearchRun["status"];
  switch (outcome.kind) {
    case "startFailed":
      // The adapter never got a container running, so there is nothing to
      // report on: this genuinely is an adapter failure, not a run result.
      return err(
        appError("DOCKER_RUN_FAILED", outcome.reason, { image: options.image }),
      );
    case "exited":
      status = outcome.exitCode === 0 ? "succeeded" : "failed";
      break;
    case "timedOut":
      // The run was terminated by us, not by the experiment. "cancelled" is
      // already part of the ResearchRun status enum, so the record and its
      // partial logs survive instead of vanishing.
      status = "cancelled";
      break;
  }

  const { stdout, stderr, durationMs } = outcome;
  const combinedOutput = `${stdout}\n${stderr}`;
  const metrics = parseMetrics(combinedOutput);

  const wikiPath = `runs/${runId}.md`;
  const pageId = newPageId();

  const run: ResearchRun = {
    id: runId,
    schemaVersion: 1,
    name: options.name,
    description: options.description,
    status,
    runner: options.image,
    config: options.config ?? {},
    metrics,
    logs: combinedOutput.slice(0, 64 * 1024),
    wikiPagePath: wikiPath,
    wikiPageId: pageId,
    startedAt,
    finishedAt,
    ...(outcome.kind === "exited" ? { exitCode: outcome.exitCode } : {}),
  };

  const metricsTable =
    metrics.length > 0
      ? `\n\n## Metrics\n\n| Metric | Value | Step |\n|--------|-------|------|\n` +
        metrics
          .map(
            (m) =>
              `| ${m.name} | ${m.value}${m.unit ? " " + m.unit : ""} | ${m.step ?? "-"} |`,
          )
          .join("\n")
      : "";

  const body = `# ${options.name}

${options.description}

**Status:** ${run.status}  
**Image:** \`${options.image}\`  
**Duration:** ${(durationMs / 1000).toFixed(1)}s  
**Exit Code:** ${
    outcome.kind === "exited"
      ? outcome.exitCode
      : `none — timed out after ${(outcome.timeoutMs / 1000).toFixed(1)}s`
  }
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
