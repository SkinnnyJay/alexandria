import { describe, expect, it } from "vitest";
import { dockerRun, validateDockerRunOptions } from "./index.js";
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

/** Build a fake exec seam that rejects with a Node-shaped child-process error. */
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
