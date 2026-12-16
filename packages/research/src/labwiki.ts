/**
 * LabWiki research workflow: runs a Docker experiment, extracts metrics,
 * and generates a wiki page summarizing the run.
 *
 * Docker I/O is injected via ResearchRunnerPort so this package never imports adapters.
 *
 * @packageDocumentation
 */
import type { KnowledgePatch, ResearchRun } from "@alexandria/contracts";
import { WorkflowRunStatus } from "@alexandria/contracts";
import { newPageId, newResearchRunId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import { OUTCOME } from "./labwiki/outcome.js";
import { reportPatch } from "./labwiki/report.js";
import { parseMetrics } from "./metric-parser.js";

const MAX_LOG_CHARS = 65_536;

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
      kind: typeof OUTCOME.exited;
      exitCode: number;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | {
      kind: typeof OUTCOME.timedOut;
      timeoutMs: number;
      stdout: string;
      stderr: string;
      durationMs: number;
    }
  | { kind: typeof OUTCOME.startFailed; reason: string; durationMs: number };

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

type Finished = Exclude<
  DockerExecutionResult,
  { kind: typeof OUTCOME.startFailed }
>;

function statusOf(outcome: Finished): ResearchRun["status"] {
  if (outcome.kind === OUTCOME.timedOut) {
    return WorkflowRunStatus.enum.cancelled;
  }
  return outcome.exitCode === 0
    ? WorkflowRunStatus.enum.succeeded
    : WorkflowRunStatus.enum.failed;
}

async function runContainer(
  options: LabWikiRunOptions,
  runner: ResearchRunnerPort,
): Promise<Result<Finished>> {
  const result = await runner.run({
    image: options.image,
    ...(options.timeoutMs !== undefined
      ? { timeoutMs: options.timeoutMs }
      : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
    ...(options.volumes !== undefined ? { volumes: options.volumes } : {}),
  });
  if (!result.ok) return err(result.error);
  const outcome = result.value;
  if (outcome.kind === OUTCOME.startFailed) {
    return err(
      appError(ErrorCode.enum.DOCKER_RUN_FAILED, outcome.reason, {
        image: options.image,
      }),
    );
  }
  return ok(outcome);
}

export async function labWikiRun(
  options: LabWikiRunOptions,
  runner: ResearchRunnerPort,
): Promise<Result<{ run: ResearchRun; patch: KnowledgePatch }>> {
  if (!(await runner.isAvailable())) {
    return err(
      appError(
        ErrorCode.enum.DOCKER_NOT_AVAILABLE,
        "Docker is not available in PATH",
      ),
    );
  }

  const runId = newResearchRunId();
  const startedAt = new Date().toISOString();
  const executed = await runContainer(options, runner);
  const finishedAt = new Date().toISOString();
  if (!executed.ok) return executed;

  const outcome = executed.value;
  const combinedOutput = `${outcome.stdout}\n${outcome.stderr}`;
  const wikiPath = `runs/${runId}.md`;
  const pageId = newPageId();

  const run: ResearchRun = {
    id: runId,
    schemaVersion: 1,
    name: options.name,
    description: options.description,
    status: statusOf(outcome),
    runner: options.image,
    config: options.config ?? {},
    metrics: parseMetrics(combinedOutput),
    logs: combinedOutput.slice(0, MAX_LOG_CHARS),
    wikiPagePath: wikiPath,
    wikiPageId: pageId,
    startedAt,
    finishedAt,
    ...(outcome.kind === OUTCOME.exited ? { exitCode: outcome.exitCode } : {}),
  };

  const patch = reportPatch(
    {
      run,
      durationMs: outcome.durationMs,
      timeoutMs:
        outcome.kind === OUTCOME.timedOut ? outcome.timeoutMs : undefined,
    },
    pageId,
    wikiPath,
  );
  return ok({ run, patch });
}
