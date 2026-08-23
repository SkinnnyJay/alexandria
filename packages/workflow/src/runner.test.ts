import { describe, expect, it, vi } from "vitest";
import { newWorkflowRunId } from "@alexandria/domain";
import { appError, err, ok } from "@alexandria/errors";
import type { WorkflowRun } from "@alexandria/contracts";
import { runStep } from "./runner.js";

function run(budgetUsd = 0): WorkflowRun {
  return {
    id: newWorkflowRunId(),
    schemaVersion: 1,
    workflowName: "test",
    status: "running",
    steps: [],
    triggerInput: {},
    totalTokensUsed: 0,
    totalCostUsd: 0,
    budgetUsd,
    startedAt: new Date().toISOString(),
  };
}

const logger = { error: vi.fn(), warn: vi.fn() };

describe("runStep", () => {
  it("records successful usage and updates the per-run ledger", async () => {
    const workflowRun = run(1);
    const result = await runStep(
      {
        name: "complete",
        run: async () =>
          ok({
            value: "done",
            usage: { inputTokens: 3, outputTokens: 5, estimatedCostUsd: 0.25 },
          }),
      },
      { budgetUsd: 1, spentUsd: 0, logger },
      null,
      workflowRun,
    );

    expect(result).toEqual(expect.objectContaining({ ok: true }));
    expect(workflowRun.totalTokensUsed).toBe(8);
    expect(workflowRun.totalCostUsd).toBe(0.25);
    expect(workflowRun.steps).toEqual([
      expect.objectContaining({
        name: "complete",
        status: "succeeded",
        attempt: 1,
      }),
    ]);
  });

  it("retries a recoverable error and records the final attempt", async () => {
    const workflowRun = run();
    let attempts = 0;
    const result = await runStep(
      {
        name: "retry",
        maxAttempts: 2,
        retryDelayMs: 0,
        run: async () =>
          ++attempts === 1
            ? err(appError("INTERNAL_ERROR", "transient"))
            : ok("recovered"),
      },
      { budgetUsd: 0, spentUsd: 0, logger },
      null,
      workflowRun,
    );

    expect(result).toEqual(expect.objectContaining({ ok: true }));
    expect(attempts).toBe(2);
    expect(workflowRun.steps).toEqual([
      expect.objectContaining({
        status: "succeeded",
        attempt: 2,
        maxAttempts: 2,
      }),
    ]);
  });

  it("does not invoke a step once its run budget is exhausted", async () => {
    const workflowRun = run(0.1);
    const invoke = vi.fn(async () => ok("unexpected"));

    const result = await runStep(
      { name: "blocked", run: invoke },
      { budgetUsd: 0.1, spentUsd: 0.1, logger },
      null,
      workflowRun,
    );

    expect(result).toEqual(expect.objectContaining({ ok: false }));
    expect(invoke).not.toHaveBeenCalled();
    if (result.ok) return;
    expect(result.error.code).toBe("WORKFLOW_BUDGET_EXCEEDED");
  });
});
