import { describe, expect, it, vi } from "vitest";
import { appError, err, ok } from "@alexandria/errors";
import { labWikiRun } from "./labwiki.js";

describe("labWikiRun", () => {
  it("fails before invoking the runner when Docker is unavailable", async () => {
    const run = vi.fn();
    const result = await labWikiRun(
      { name: "test", description: "test run", image: "alpine:3.20" },
      { isAvailable: async () => false, run },
    );

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error.code).toBe("DOCKER_NOT_AVAILABLE");
    expect(run).not.toHaveBeenCalled();
  });

  it("propagates runner failures without creating a misleading wiki patch", async () => {
    const result = await labWikiRun(
      { name: "test", description: "test run", image: "alpine:3.20" },
      {
        isAvailable: async () => true,
        run: async () => err(appError("DOCKER_RUN_FAILED", "container failed")),
      },
    );

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error.code).toBe("DOCKER_RUN_FAILED");
  });

  it("records output metrics and creates a bounded, valid research patch", async () => {
    const run = vi.fn().mockResolvedValue(
      ok({
        kind: "exited",
        exitCode: 0,
        stdout: "accuracy: 0.91\nloss=0.2 step=4",
        stderr: "",
        durationMs: 1_250,
      }),
    );
    const result = await labWikiRun(
      {
        name: "Embedding quality",
        description: "Check retrieval quality",
        image: "alpine:3.20",
        config: { seed: 7 },
        env: ["SEED=7"],
        timeoutMs: 500,
      },
      { isAvailable: async () => true, run },
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(run).toHaveBeenCalledWith({
      image: "alpine:3.20",
      env: ["SEED=7"],
      timeoutMs: 500,
    });
    expect(result.value.run).toMatchObject({
      name: "Embedding quality",
      status: "succeeded",
      runner: "alpine:3.20",
      config: { seed: 7 },
      exitCode: 0,
    });
    expect(result.value.run.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "accuracy", value: 0.91 }),
        expect.objectContaining({ name: "loss", value: 0.2, step: 4 }),
      ]),
    );
    expect(result.value.patch).toMatchObject({
      op: "create",
      state: "staged",
      phase: "research",
      targetPath: `runs/${result.value.run.id}.md`,
    });
    expect(result.value.patch.proposedContent).toContain("## Metrics");
    expect(result.value.patch.proposedContent).toContain("Embedding quality");
  });

  it("keeps a timed-out run as a cancelled record with its partial logs", async () => {
    const result = await labWikiRun(
      { name: "Long train", description: "5 minute job", image: "alpine:3.20" },
      {
        isAvailable: async () => true,
        run: async () =>
          ok({
            kind: "timedOut",
            timeoutMs: 300_000,
            stdout: "epoch 1 accuracy: 0.42",
            stderr: "still going",
            durationMs: 300_010,
          }),
      },
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.value.run.status).toBe("cancelled");
    expect(result.value.run.exitCode).toBeUndefined();
    expect(result.value.run.logs).toContain("epoch 1 accuracy: 0.42");
    expect(result.value.run.logs).toContain("still going");
    expect(result.value.run.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "accuracy", value: 0.42 }),
      ]),
    );
    expect(result.value.patch.proposedContent).toContain("timed out after");
  });

  it("reports a container that never started as an adapter error", async () => {
    const result = await labWikiRun(
      { name: "test", description: "test run", image: "alpine:3.20" },
      {
        isAvailable: async () => true,
        run: async () =>
          ok({
            kind: "startFailed",
            reason: "spawn docker ENOENT",
            durationMs: 2,
          }),
      },
    );

    expect(result).toMatchObject({ ok: false });
    if (result.ok) return;
    expect(result.error.code).toBe("DOCKER_RUN_FAILED");
    expect(result.error.message).toContain("ENOENT");
  });
});
