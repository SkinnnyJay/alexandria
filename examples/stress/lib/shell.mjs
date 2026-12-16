import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CLI } from "./config.mjs";

export const execFileAsync = promisify(execFile);

const CLI_BUFFER_BYTES = 33_554_432;
const GIT_BUFFER_BYTES = 16_777_216;
const QUIET_LOGS = ["--log-level", "error"];

export function initVault(vault) {
  return execFileAsync(process.execPath, [
    CLI,
    ...QUIET_LOGS,
    "vault:init",
    vault,
  ]);
}

export async function alex(vault, args, { allowFailure = false, cwd } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [CLI, "--vault", vault, ...QUIET_LOGS, ...args],
      { maxBuffer: CLI_BUFFER_BYTES, cwd },
    );
    return stdout + stderr;
  } catch (e) {
    if (allowFailure) return `${e.stdout ?? ""}${e.stderr ?? ""}`;
    throw new Error(
      `alex ${args.join(" ")} failed (exit ${e.code}):\n${e.stdout ?? ""}${e.stderr ?? ""}`,
    );
  }
}

export async function git(vault, args) {
  const { stdout } = await execFileAsync("git", ["-C", vault, ...args], {
    maxBuffer: GIT_BUFFER_BYTES,
  });
  return stdout.trim();
}

export async function commitCount(vault) {
  return Number(await git(vault, ["rev-list", "--count", "HEAD"]));
}

export function workingTreeStatus(vault) {
  return git(vault, ["status", "--porcelain"]);
}

export async function trackedFiles(vault, ...pathspec) {
  return (await git(vault, ["ls-files", ...pathspec]))
    .split("\n")
    .filter(Boolean);
}

/** Commit one path under a throwaway identity. */
export async function commitAs(vault, author, message, path) {
  await git(vault, ["add", "--", path]);
  await git(vault, [
    "-c",
    `user.name=${author}`,
    "-c",
    `user.email=${author}@test`,
    "commit",
    "-qm",
    message,
    "--",
    path,
  ]);
}

export async function pool(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      for (;;) {
        const i = next++;
        if (i >= tasks.length) return;
        results[i] = await tasks[i]();
      }
    },
  );
  await Promise.all(workers);
  return results;
}
