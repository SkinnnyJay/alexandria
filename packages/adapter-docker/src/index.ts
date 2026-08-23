/**
 * Docker runner for research experiments.
 * Executes a container with network disabled by default and optional image allowlist.
 *
 * @packageDocumentation
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const execFileAsync = promisify(execFile);
const logger = createLogger("adapter-docker");

const MAX_LOG_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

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
 * A `Result` error from {@link dockerRun} now means only "the adapter could not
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
        appError("DOCKER_RUN_FAILED", `Environment variable blocked: ${key}`),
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
      appError("DOCKER_RUN_FAILED", `Image not in allowlist: ${options.image}`),
    );
  }

  if ((options.volumes?.length ?? 0) > 0 && options.allowVolumes !== true) {
    return err(
      appError(
        "DOCKER_RUN_FAILED",
        "Host volume mounts are disabled; set allowVolumes to override",
      ),
    );
  }

  return ok(undefined);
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

  const dockerArgs: string[] = [
    "run",
    "--network=none",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
  ];
  if (autoRemove) dockerArgs.push("--rm");
  for (const e of envResult.value) dockerArgs.push("-e", e);
  for (const v of volumes) dockerArgs.push("-v", v);
  dockerArgs.push(image, ...args);

  // Never log env values: redact everything after `-e KEY=`.
  const redactedArgs = dockerArgs.map((arg, i) =>
    dockerArgs[i - 1] === "-e" ? `${arg.split("=")[0] ?? ""}=***` : arg,
  );
  logger.info({ image, args: redactedArgs }, "docker run");
  const startedAt = Date.now();

  try {
    const { stdout, stderr } = await exec("docker", dockerArgs, {
      timeout: timeoutMs,
      maxBuffer: MAX_LOG_BYTES * 4,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });

    const durationMs = Date.now() - startedAt;
    logger.info({ image, durationMs, exitCode: 0 }, "docker run succeeded");

    return ok({
      kind: "exited",
      exitCode: 0,
      stdout: stdout.slice(0, MAX_LOG_BYTES),
      stderr: stderr.slice(0, MAX_LOG_BYTES),
      durationMs,
    });
  } catch (caught: unknown) {
    const durationMs = Date.now() - startedAt;
    // Node populates `code` with a numeric exit status, the string 'ENOENT'
    // when the binary is missing, or null when the child died from a signal —
    // so it is read as unknown and narrowed, never asserted to be a number.
    const e = (caught ?? {}) as {
      code?: unknown;
      signal?: NodeJS.Signals | null;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
      message?: string;
    };
    const stdout = (e.stdout ?? "").slice(0, MAX_LOG_BYTES);
    const stderr = (e.stderr ?? "").slice(0, MAX_LOG_BYTES);

    // Killed/signalled is checked BEFORE a numeric `code`: a child that exits
    // nonzero at almost exactly the deadline carries both, and reporting that
    // as a clean exit would hide the fact that we terminated it.
    //
    // Honest limitation: this adapter passes no `--name`, so Node's timeout
    // sends SIGTERM to the `docker` CLI client, not to the container. The
    // container may well still be running; nothing here stops or removes it.
    // Reporting `timedOut` makes that visible — it does not clean anything up.
    if (e.signal != null || e.killed === true) {
      logger.warn(
        { image, durationMs, timeoutMs, signal: e.signal },
        "docker run timed out; container may still be running",
      );
      return ok({ kind: "timedOut", timeoutMs, stdout, stderr, durationMs });
    }

    if (typeof e.code === "number") {
      return ok({
        kind: "exited",
        exitCode: e.code,
        stdout,
        stderr,
        durationMs,
      });
    }

    const reason =
      e.message ??
      (typeof e.code === "string" ? e.code : undefined) ??
      "docker run failed";
    logger.error({ image, error: reason }, "docker run failed to start");
    return ok({ kind: "startFailed", reason, durationMs });
  }
}

/** Check if Docker is available in PATH */
export async function isDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync("docker", ["info"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}
