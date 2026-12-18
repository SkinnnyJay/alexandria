import { describe, expect, it } from "vitest";
import {
  buildDockerArgs,
  dockerRun,
  validateDockerRunOptions,
} from "./index.js";
import type { DockerExec, DockerRunOptions } from "./index.js";

describe("validateDockerRunOptions", () => {
  it("denies every image when no allowlist is configured", () => {
    const result = validateDockerRunOptions({
      image: "alpine:3.20",
      allowedImages: [],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Image not in allowlist");
  });

  it("allows only an explicitly configured image", () => {
    expect(
      validateDockerRunOptions({
        image: "alpine:3.20",
        allowedImages: ["alpine:3.20"],
      }).ok,
    ).toBe(true);
    expect(
      validateDockerRunOptions({
        image: "alpine:latest",
        allowedImages: ["alpine:3.20"],
      }).ok,
    ).toBe(false);
  });

  it("denies host volumes unless the caller explicitly enables them", () => {
    const result = validateDockerRunOptions({
      image: "alpine:3.20",
      allowedImages: ["alpine:3.20"],
      volumes: ["/host:/container"],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Host volume mounts are disabled");
  });

  it("blocks credential-like environment variables before invoking Docker", async () => {
    const result = await dockerRun({
      image: "alpine:3.20",
      allowedImages: ["alpine:3.20"],
      env: ["OPENAI_API_KEY=secret"],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("Environment variable blocked");
  });
});

function failingExec(error: unknown): DockerExec {
  return () => Promise.reject(error);
}

const RUN: DockerRunOptions = {
  image: "alpine:3.20",
  allowedImages: ["alpine:3.20"],
};

describe("dockerRun outcome classification", () => {
  it("reports a numeric exit code as an `exited` outcome", async () => {
    const result = await dockerRun(
      RUN,
      failingExec({ code: 3, stdout: "out", stderr: "boom" }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      kind: "exited",
      exitCode: 3,
      stdout: "out",
      stderr: "boom",
    });
  });

  it("reports a signal kill as `timedOut` and preserves partial output", async () => {
    const result = await dockerRun(
      { ...RUN, timeoutMs: 1234 },
      failingExec({
        code: null,
        signal: "SIGTERM",
        killed: true,
        stdout: "epoch 1 done",
        stderr: "warning: slow",
      }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      kind: "timedOut",
      timeoutMs: 1234,
      stdout: "epoch 1 done",
      stderr: "warning: slow",
    });
  });

  it("reports a missing docker binary as `startFailed`, not a run result", async () => {
    const result = await dockerRun(
      RUN,
      failingExec({ code: "ENOENT", message: "spawn docker ENOENT" }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({ kind: "startFailed" });
    if (result.value.kind !== "startFailed") return;
    expect(result.value.reason).toContain("ENOENT");
  });

  it("resolves a nonzero exit that was also killed as `timedOut`, not a clean exit", async () => {
    const result = await dockerRun(
      RUN,
      failingExec({ code: 1, killed: true, stdout: "partial", stderr: "" }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("timedOut");
    if (result.value.kind !== "timedOut") return;
    expect(result.value.stdout).toBe("partial");
  });

  it("reports a clean run as `exited` with code 0", async () => {
    const result = await dockerRun(RUN, () =>
      Promise.resolve({ stdout: "hello", stderr: "" }),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toMatchObject({
      kind: "exited",
      exitCode: 0,
      stdout: "hello",
    });
  });
});

interface Call {
  args: string[];
}

function recordingExec(firstFailure?: unknown): {
  exec: DockerExec;
  calls: Call[];
} {
  const calls: Call[] = [];
  const exec: DockerExec = (_file, args) => {
    calls.push({ args });
    if (calls.length === 1 && firstFailure !== undefined) {
      return Promise.reject(firstFailure);
    }
    return Promise.resolve({ stdout: "", stderr: "" });
  };
  return { exec, calls };
}

describe("buildDockerArgs", () => {
  const base = {
    image: "alpine:3.20",
    env: [],
    volumes: [],
    args: ["echo", "hi"],
    autoRemove: true,
    memory: "512m",
    pidsLimit: 256,
    name: "alexandria-test",
  };

  it("names the container and sets memory and pids limits before the image", () => {
    const argv = buildDockerArgs(base, []);
    expect(argv).toContain("--name=alexandria-test");
    expect(argv).toContain("--memory=512m");
    expect(argv).toContain("--pids-limit=256");
    expect(argv.indexOf("--pids-limit=256")).toBeLessThan(
      argv.indexOf("alpine:3.20"),
    );
    expect(argv.slice(-3)).toEqual(["alpine:3.20", "echo", "hi"]);
  });

  it("honours overrides", () => {
    const argv = buildDockerArgs({ ...base, memory: "2g", pidsLimit: 64 }, []);
    expect(argv).toContain("--memory=2g");
    expect(argv).toContain("--pids-limit=64");
  });
});

describe("dockerRun container lifecycle", () => {
  it("passes a generated name and default limits to docker run", async () => {
    const { exec, calls } = recordingExec();
    await dockerRun(RUN, exec);
    const argv = calls[0]?.args ?? [];
    expect(argv.some((a) => /^--name=alexandria-[0-9a-f-]{36}$/.test(a))).toBe(
      true,
    );
    expect(argv).toContain("--memory=512m");
    expect(argv).toContain("--pids-limit=256");
  });

  it("removes the container when output exceeds the buffer", async () => {
    const { exec, calls } = recordingExec({
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
      killed: true,
      signal: "SIGTERM",
      message: "maxBuffer length exceeded",
    });
    const result = await dockerRun({ ...RUN, name: "alexandria-x" }, exec);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.kind).toBe("startFailed");
    expect(calls[1]?.args).toEqual(["rm", "-f", "alexandria-x"]);
  });

  it("removes the container after a timeout", async () => {
    const { exec, calls } = recordingExec({ killed: true, signal: "SIGTERM" });
    await dockerRun({ ...RUN, name: "alexandria-y" }, exec);
    expect(calls[1]?.args).toEqual(["rm", "-f", "alexandria-y"]);
  });

  it("does not run cleanup after a normal exit", async () => {
    const { exec, calls } = recordingExec({ code: 2, stdout: "", stderr: "" });
    await dockerRun(RUN, exec);
    expect(calls).toHaveLength(1);
  });

  it("survives a failing cleanup", async () => {
    const exec: DockerExec = () => Promise.reject(new Error("daemon down"));
    const result = await dockerRun(RUN, exec);
    expect(result.ok).toBe(true);
  });
});
