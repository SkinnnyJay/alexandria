/**
 * WorkflowRun ledger round-trip.
 */
import { describe, it, expect, beforeEach } from "vitest";
import Database from "better-sqlite3";
import { newWorkflowRunId } from "@alexandria/domain";
import type { WorkflowRun } from "@alexandria/contracts";
import { runMigrations } from "./db.js";
import { SqliteWorkflowRunStore } from "./workflow-run-store.js";

const now = "2026-01-01T00:00:00.000Z";

function makeRun(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: newWorkflowRunId(),
    schemaVersion: 1,
    workflowName: "llm-generate-patch",
    status: "succeeded",
    steps: [
      {
        name: "llm-generate-patch",
        status: "succeeded",
        input: null,
        tokensUsed: 1200,
        costUsd: 0.012,
        attempt: 2,
        maxAttempts: 3,
      },
    ],
    triggerInput: { claimCount: 3 },
    totalTokensUsed: 1200,
    totalCostUsd: 0.012,
    budgetUsd: 1,
    startedAt: now,
    finishedAt: "2026-01-01T00:00:04.000Z",
    ...overrides,
  };
}

describe("SqliteWorkflowRunStore", () => {
  let store: SqliteWorkflowRunStore;

  beforeEach(() => {
    const db = new Database(":memory:");
    runMigrations(db);
    store = new SqliteWorkflowRunStore(db);
  });

  it("round-trips a run with its accounting intact", async () => {
    const run = makeRun();
    expect((await store.save(run)).ok).toBe(true);

    const read = await store.get(run.id);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.id).toBe(run.id);
    expect(read.value.workflowName).toBe("llm-generate-patch");
    expect(read.value.status).toBe("succeeded");
    expect(read.value.totalTokensUsed).toBe(1200);
    expect(read.value.totalCostUsd).toBeCloseTo(0.012, 6);
    expect(read.value.budgetUsd).toBe(1);
    expect(read.value.finishedAt).toBe("2026-01-01T00:00:04.000Z");
  });

  it("keeps per-step accounting but not the prompt payloads", async () => {
    const run = makeRun({
      steps: [
        {
          name: "llm-generate-patch",
          status: "succeeded",
          input: { prompt: "x".repeat(50_000) },
          output: { content: "y".repeat(50_000) },
          tokensUsed: 900,
          costUsd: 0.009,
          attempt: 3,
          maxAttempts: 3,
        },
      ],
    });
    await store.save(run);

    const read = await store.get(run.id);
    if (!read.ok) throw new Error("expected ok");
    const step = read.value.steps[0];
    expect(step?.attempt).toBe(3);
    expect(step?.tokensUsed).toBe(900);
    expect(step?.costUsd).toBeCloseTo(0.009, 6);
    // The ledger is an audit record, not a transcript store.
    expect(step?.input).toBeNull();
    expect(step?.output).toBeUndefined();
    expect(JSON.stringify(read.value)).not.toContain("xxxxx");
  });

  it("records a failed run with its error", async () => {
    const run = makeRun({
      status: "failed",
      error: "model returned no frontmatter",
      steps: [],
    });
    await store.save(run);

    const read = await store.get(run.id);
    if (!read.ok) throw new Error("expected ok");
    expect(read.value.status).toBe("failed");
    expect(read.value.error).toBe("model returned no frontmatter");
  });

  it("reports a missing run rather than returning an empty one", async () => {
    const read = await store.get(newWorkflowRunId());
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.error.code).toBe("WORKFLOW_RUN_NOT_FOUND");
  });

  it("is idempotent — re-saving the same id updates in place", async () => {
    const run = makeRun({ status: "running" });
    await store.save(run);
    await store.save({ ...run, status: "succeeded", totalCostUsd: 0.05 });

    const read = await store.get(run.id);
    if (!read.ok) throw new Error("expected ok");
    expect(read.value.status).toBe("succeeded");
    expect(read.value.totalCostUsd).toBeCloseTo(0.05, 6);
  });
});
