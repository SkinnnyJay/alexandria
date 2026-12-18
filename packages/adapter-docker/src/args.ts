/**
 * Pure policy and argv construction for `docker run`. No process is spawned
 * here, so it is unit-tested without a Docker daemon.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";

/** Default `--memory` for a research container. */
export const DEFAULT_DOCKER_MEMORY = "512m";
/** Default `--pids-limit` for a research container. */
export const DEFAULT_DOCKER_PIDS_LIMIT = 256;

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
  /** `--memory` limit, e.g. "1g" (default "512m") */
  memory?: string;
  /** `--pids-limit` (default 256) */
  pidsLimit?: number;
  /** Container name; defaults to a unique `alexandria-<uuid>` */
  name?: string;
}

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

export function scrubEnv(env: string[]): Result<string[]> {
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
  Required<
    Pick<
      DockerRunOptions,
      | "env"
      | "volumes"
      | "args"
      | "autoRemove"
      | "memory"
      | "pidsLimit"
      | "name"
    >
  >;

/** Build the `docker run` argv. Pure, so it is unit-tested without a daemon. */
export function buildDockerArgs(
  options: ResolvedOptions,
  env: string[],
): string[] {
  const dockerArgs = [
    "run",
    `--name=${options.name}`,
    `--memory=${options.memory}`,
    `--pids-limit=${options.pidsLimit}`,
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

export function redactEnv(dockerArgs: string[]): string[] {
  return dockerArgs.map((arg, i) =>
    dockerArgs[i - 1] === "-e" ? `${arg.split("=")[0] ?? ""}=***` : arg,
  );
}
