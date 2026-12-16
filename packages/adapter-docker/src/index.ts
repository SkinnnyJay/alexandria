/**
 * Docker runner for research experiments.
 * Executes a container with network disabled by default and optional image allowlist.
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const execFileAsync = promisify(execFile);
const logger = createLogger("adapter-docker");

const MAX_LOG_BYTES = 65_536;
const DEFAULT_TIMEOUT_MS = 300_000;
const EXEC_BUFFER_BYTES = 262_144;
const AVAILABILITY_TIMEOUT_MS = 5_000;

export interface DockerRunOptions {
  image: string;
  /** Environment variables as KEY=VALUE strings */
  env?: string[];
  /** Volume mounts as host:container strings — rejected by default */
  volumes?: string[];
  /** Command arguments to pass after the image */
  args?: string[];
  /** Timeout in milliseconds (default 5 minutes) */
  timeoutMs?: number;
  /** --rm: auto-remove container after run (default true) */
  autoRemove?: boolean;
  /** Allow host volume mounts (default false) */
  allowVolumes?: boolean;
  /** Optional allowlist of exact image names/tags */
  allowedImages?: string[];
}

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

const BLOCKED_ENV_PREFIXES = [
  "AWS_",
  "GOOGLE_",
  "AZURE_",
  "OPENAI_",
  "ANTHROPIC_",
  "PATH",
  "LD_",
  "DYLD_",
];

function scrubEnv(env: string[]): Result<string[]> {
  const scrubbed: string[] = [];
  for (const entry of env) {
    const key = entry.split("=")[0] ?? "";
    if (BLOCKED_ENV_PREFIXES.some((p) => key === p || key.startsWith(p))) {
      return err(
        appError(
          ErrorCode.enum.DOCKER_RUN_FAILED,
          `Environment variable blocked: ${key}`,
        ),
      );
    }
    scrubbed.push(entry);
  }
  return ok(scrubbed);
}

/** Validate the host-level execution policy before Docker is invoked. */
export function validateDockerRunOptions(
  options: Pick<
    DockerRunOptions,
    "image" | "volumes" | "allowVolumes" | "allowedImages"
  >,
): Result<void> {
  const allowedImages = options.allowedImages ?? [];
  if (!allowedImages.includes(options.image)) {
    return err(
      appError(
        ErrorCode.enum.DOCKER_RUN_FAILED,
        `Image not in allowlist: ${options.image}`,
      ),
    );
  }

  if ((options.volumes?.length ?? 0) > 0 && options.allowVolumes !== true) {
    return err(
      appError(
        ErrorCode.enum.DOCKER_RUN_FAILED,
        "Host volume mounts are disabled; set allowVolumes to override",
      ),
    );
  }

  return ok(undefined);
}

type ResolvedOptions = DockerRunOptions &
  Required<Pick<DockerRunOptions, "env" | "volumes" | "args" | "autoRemove">>;

function buildDockerArgs(options: ResolvedOptions, env: string[]): string[] {
  const dockerArgs = [
    "run",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
  ];
  if (options.autoRemove) dockerArgs.push("--rm");
  for (const e of env) dockerArgs.push("-e", e);
  for (const v of options.volumes) dockerArgs.push("-v", v);
  dockerArgs.push(options.image, ...options.args);
  return dockerArgs;
}

function redactEnv(dockerArgs: string[]): string[] {
  return dockerArgs.map((arg, i) =>
    dockerArgs[i - 1] === "-e" ? `${arg.split("=")[0] ?? ""}=***` : arg,
  );
}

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

  // Check signals before numeric `code`. The timeout kills the docker CLI, not necessarily
  // the container.
  if (e.signal != null || e.killed === true) {
    logger.warn(
      { image, durationMs, timeoutMs, signal: e.signal },
      "docker run timed out; container may still be running",
    );
    return { kind: "timedOut", timeoutMs, stdout, stderr, durationMs };
  }
  if (typeof e.code === "number") {
    return {
      kind: "exited",
      exitCode: e.code,
      stdout,
      stderr,
      durationMs,
    };
  }
  return startFailure(image, e, durationMs);
}

async function execute(
  exec: DockerExec,
  image: string,
  dockerArgs: string[],
  timeoutMs: number,
): Promise<DockerRunOutcome> {
  const startedAt = Date.now();
  try {
    const { stdout, stderr } = await exec("docker", dockerArgs, {
      timeout: timeoutMs,
      maxBuffer: EXEC_BUFFER_BYTES,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    const durationMs = Date.now() - startedAt;
    logger.info({ image, durationMs, exitCode: 0 }, "docker run succeeded");
    return {
      kind: "exited",
      exitCode: 0,
      stdout: stdout.slice(0, MAX_LOG_BYTES),
      stderr: stderr.slice(0, MAX_LOG_BYTES),
      durationMs,
    };
  } catch (caught: unknown) {
    const durationMs = Date.now() - startedAt;
    return failureOutcome(image, caught, { durationMs, timeoutMs });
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
    { image, env, volumes, args, autoRemove },
    envResult.value,
  );
  logger.info({ image, args: redactEnv(dockerArgs) }, "docker run");
  return ok(await execute(exec, image, dockerArgs, timeoutMs));
}

/** Check if Docker is available in PATH */
export async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], {
      timeout: AVAILABILITY_TIMEOUT_MS,
    });
    return true;
  } catch {
    return false;
  }
}
