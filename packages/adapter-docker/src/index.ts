/**
 * Docker runner for research experiments.
 * Executes a container with network disabled by default and optional image allowlist.
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import type { Result } from "@alexandria/errors";
import { ok } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";
import {
  DEFAULT_DOCKER_MEMORY,
  DEFAULT_DOCKER_PIDS_LIMIT,
  buildDockerArgs,
  redactEnv,
  scrubEnv,
  validateDockerRunOptions,
} from "./args.js";
import type { DockerRunOptions } from "./args.js";

export {
  DEFAULT_DOCKER_MEMORY,
  DEFAULT_DOCKER_PIDS_LIMIT,
  buildDockerArgs,
  validateDockerRunOptions,
};
export type { DockerRunOptions };

const execFileAsync = promisify(execFile);
const logger = createLogger("adapter-docker");

const DOCKER_BIN = "docker";
const EXITED = "exited" as const;
const MAX_LOG_BYTES = 65_536;
const DEFAULT_TIMEOUT_MS = 300_000;
const EXEC_BUFFER_BYTES = 262_144;
const AVAILABILITY_TIMEOUT_MS = 5_000;
const CLEANUP_TIMEOUT_MS = 15_000;
const MAXBUFFER_CODE = "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
const CONTAINER_NAME_PREFIX = "alexandria-";

/**
 * What actually happened to the child process.
 *
 * A `Result` error from {@link dockerRun} means only "the adapter could not
 * produce an outcome at all"; every observable ending — including a container
 * that never started — is a value, so callers can record partial work instead
 * of discarding it.
 */
export type DockerRunOutcome =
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

/**
 * Seam for tests: the subprocess launcher used by {@link dockerRun}.
 * Defaults to `promisify(execFile)`.
 */
export type DockerExec = (
  file: string,
  args: string[],
  options: {
    timeout: number;
    maxBuffer: number;
    env: Record<string, string>;
  },
) => Promise<{ stdout: string; stderr: string }>;

const defaultExec: DockerExec = (file, args, options) =>
  execFileAsync(file, args, options);

interface ExecFailure {
  code?: unknown;
  signal?: NodeJS.Signals | null;
  killed?: boolean;
  stdout?: string;
  stderr?: string;
  message?: string;
}

function startFailure(
  image: string,
  e: ExecFailure,
  durationMs: number,
): DockerRunOutcome {
  const reason =
    e.message ??
    (typeof e.code === "string" ? e.code : undefined) ??
    "docker run failed";
  logger.error({ image, error: reason }, "docker run failed to start");
  return { kind: "startFailed", reason, durationMs };
}

function failureOutcome(
  image: string,
  caught: unknown,
  timing: { durationMs: number; timeoutMs: number },
): DockerRunOutcome {
  const { durationMs, timeoutMs } = timing;
  // `code` may be a number, 'ENOENT', or null (signal), so narrow from unknown.
  const e = (caught ?? {}) as ExecFailure;
  const stdout = (e.stdout ?? "").slice(0, MAX_LOG_BYTES);
  const stderr = (e.stderr ?? "").slice(0, MAX_LOG_BYTES);

  // Node kills the child when output passes maxBuffer and sets `killed`, so
  // test this before the signal check or it would read as a timeout.
  if (e.code === MAXBUFFER_CODE) {
    const reason = `docker output exceeded ${EXEC_BUFFER_BYTES} bytes; container removed`;
    logger.error({ image, durationMs }, reason);
    return { kind: "startFailed", reason, durationMs };
  }

  // Check signals before numeric `code`. The timeout kills the docker CLI, not necessarily
  // the container.
  if (e.signal != null || e.killed === true) {
    logger.warn(
      { image, durationMs, timeoutMs, signal: e.signal },
      "docker run timed out; removing container",
    );
    return { kind: "timedOut", timeoutMs, stdout, stderr, durationMs };
  }
  if (typeof e.code === "number") {
    return {
      kind: EXITED,
      exitCode: e.code,
      stdout,
      stderr,
      durationMs,
    };
  }
  return startFailure(image, e, durationMs);
}

/**
 * Best-effort `docker rm -f`. Killing the docker CLI (timeout, output cap) does
 * not stop the container, so every non-exit path removes it by name.
 */
async function removeContainer(exec: DockerExec, name: string): Promise<void> {
  try {
    await exec(DOCKER_BIN, ["rm", "-f", name], {
      timeout: CLEANUP_TIMEOUT_MS,
      maxBuffer: EXEC_BUFFER_BYTES,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
  } catch (caught: unknown) {
    logger.warn(
      {
        name,
        error: caught instanceof Error ? caught.message : String(caught),
      },
      "docker rm -f failed; container may be orphaned",
    );
  }
}

async function execute(
  exec: DockerExec,
  image: string,
  dockerArgs: string[],
  timeoutMs: number,
  name: string,
): Promise<DockerRunOutcome> {
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await exec(DOCKER_BIN, dockerArgs, {
      timeout: timeoutMs,
      maxBuffer: EXEC_BUFFER_BYTES,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    const durationMs = Date.now() - startedAt;
    logger.info({ image, durationMs, exitCode: 0 }, "docker run succeeded");
    return {
      kind: EXITED,
      exitCode: 0,
      stdout: stdout.slice(0, MAX_LOG_BYTES),
      stderr: stderr.slice(0, MAX_LOG_BYTES),
      durationMs,
    };
  } catch (caught: unknown) {
    const durationMs = Date.now() - startedAt;
    const outcome = failureOutcome(image, caught, { durationMs, timeoutMs });
    if (outcome.kind !== EXITED) await removeContainer(exec, name);
    return outcome;
  }
}

export async function dockerRun(
  options: DockerRunOptions,
  exec: DockerExec = defaultExec,
): Promise<Result<DockerRunOutcome>> {
  const {
    image,
    env = [],
    volumes = [],
    args = [],
    timeoutMs = DEFAULT_TIMEOUT_MS,
    autoRemove = true,
    allowVolumes = false,
    allowedImages,
    memory = DEFAULT_DOCKER_MEMORY,
    pidsLimit = DEFAULT_DOCKER_PIDS_LIMIT,
    name = `${CONTAINER_NAME_PREFIX}${randomUUID()}`,
  } = options;

  const policyResult = validateDockerRunOptions({
    image,
    volumes,
    allowVolumes,
    ...(allowedImages !== undefined ? { allowedImages } : {}),
  });
  if (!policyResult.ok) return policyResult;

  const envResult = scrubEnv(env);
  if (!envResult.ok) return envResult;

  const dockerArgs = buildDockerArgs(
    { image, env, volumes, args, autoRemove, memory, pidsLimit, name },
    envResult.value,
  );
  logger.info({ image, args: redactEnv(dockerArgs) }, "docker run");
  return ok(await execute(exec, image, dockerArgs, timeoutMs, name));
}

/** Check if Docker is available in PATH */
export async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync(DOCKER_BIN, ["info"], {
      timeout: AVAILABILITY_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}
