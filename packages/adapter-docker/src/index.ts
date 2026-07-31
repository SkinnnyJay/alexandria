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

export interface DockerRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

const BLOCKED_ENV_PREFIXES = ["AWS_", "GOOGLE_", "AZURE_", "OPENAI_", "ANTHROPIC_", "PATH", "LD_", "DYLD_"];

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

export async function dockerRun(
  options: DockerRunOptions,
): Promise<Result<DockerRunResult>> {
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

  if (allowedImages !== undefined && allowedImages.length > 0) {
    if (!allowedImages.includes(image)) {
      return err(
        appError("DOCKER_RUN_FAILED", `Image not in allowlist: ${image}`),
      );
    }
  }

  if (volumes.length > 0 && !allowVolumes) {
    return err(
      appError(
        "DOCKER_RUN_FAILED",
        "Host volume mounts are disabled; set allowVolumes to override",
      ),
    );
  }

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

  logger.info({ image, args: dockerArgs }, "docker run");
  const startedAt = Date.now();

  try {
    const { stdout, stderr } = await execFileAsync("docker", dockerArgs, {
      timeout: timeoutMs,
      maxBuffer: MAX_LOG_BYTES * 4,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });


    const durationMs = Date.now() - startedAt;
    logger.info({ image, durationMs, exitCode: 0 }, "docker run succeeded");

    return ok({
      exitCode: 0,
      stdout: stdout.slice(0, MAX_LOG_BYTES),
      stderr: stderr.slice(0, MAX_LOG_BYTES),
      durationMs,
    });
  } catch (caught: unknown) {
    const durationMs = Date.now() - startedAt;
    const e = caught as {
      code?: number;
      stdout?: string;
      stderr?: string;
      message?: string;
    };

    if (e.code !== undefined && typeof e.code === "number") {
      return ok({
        exitCode: e.code,
        stdout: (e.stdout ?? "").slice(0, MAX_LOG_BYTES),
        stderr: (e.stderr ?? "").slice(0, MAX_LOG_BYTES),
        durationMs,
      });
    }

    logger.error({ image, error: e.message }, "docker run failed");
    return err(
      appError("DOCKER_RUN_FAILED", e.message ?? "docker run failed", {
        image,
      }),
    );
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
