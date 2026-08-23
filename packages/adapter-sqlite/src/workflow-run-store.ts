/**
 * SQLite store for WorkflowRun — the per-run LLM ledger from ADR-0011.
 *
 * `patches.workflow_run_id` records which run produced a patch. Without this
 * store that id pointed at nothing, and the step/retry/cost detail `runStep`
 * accumulates went out of scope the moment a compile finished.
 *
 * @packageDocumentation
 */
import type { WorkflowRun } from "@alexandria/contracts";
import { WorkflowRunSchema } from "@alexandria/contracts";
import type { WorkflowRunId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type { DB } from "./db.js";

interface WorkflowRunRow {
  id: string;
  schema_version: number;
  workflow_name: string;
  status: string;
  steps: string;
  trigger_input: string | null;
  total_tokens_used: number;
  total_cost_usd: number;
  budget_usd: number;
  session_id: string | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
}

function rowToRun(row: WorkflowRunRow): WorkflowRun {
  return WorkflowRunSchema.parse({
    id: row.id,
    schemaVersion: 1,
    workflowName: row.workflow_name,
    status: row.status,
    steps: JSON.parse(row.steps) as unknown,
    triggerInput:
      row.trigger_input === null
        ? undefined
        : (JSON.parse(row.trigger_input) as unknown),
    totalTokensUsed: row.total_tokens_used,
    totalCostUsd: row.total_cost_usd,
    budgetUsd: row.budget_usd,
    startedAt: row.started_at,
    ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    ...(row.finished_at !== null ? { finishedAt: row.finished_at } : {}),
    ...(row.error !== null ? { error: row.error } : {}),
  });
}

/**
 * A run's `steps` carry each step's input and output. Those hold whole prompts
 * and completions, so the ledger would grow without bound; the payloads are
 * dropped and the accounting kept.
 *
 * `input` becomes `null` rather than being omitted: `WorkflowStepSchema.input`
 * is `z.unknown()`, which Zod v4 treats as a required key, so an omitted one
 * fails to read back.
 */
function ledgerSteps(run: WorkflowRun): unknown {
  return run.steps.map(({ input: _input, output: _output, ...rest }) => ({
    ...rest,
    input: null,
  }));
}

export class SqliteWorkflowRunStore {
  constructor(private readonly db: DB) {}

  async save(run: WorkflowRun): Promise<Result<WorkflowRun>> {
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO workflow_runs
           (id, schema_version, workflow_name, status, steps, trigger_input,
            total_tokens_used, total_cost_usd, budget_usd, session_id,
            started_at, finished_at, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.id,
          run.schemaVersion,
          run.workflowName,
          run.status,
          JSON.stringify(ledgerSteps(run)),
          run.triggerInput === undefined
            ? null
            : JSON.stringify(run.triggerInput),
          run.totalTokensUsed,
          run.totalCostUsd,
          run.budgetUsd,
          run.sessionId ?? null,
          run.startedAt,
          run.finishedAt ?? null,
          run.error ?? null,
        );
      return ok(run);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError("WORKFLOW_STEP_FAILED", `Failed to save workflow run: ${msg}`),
      );
    }
  }

  async get(id: WorkflowRunId): Promise<Result<WorkflowRun>> {
    try {
      const row = this.db
        .prepare("SELECT * FROM workflow_runs WHERE id = ?")
        .get(id) as WorkflowRunRow | undefined;
      if (row === undefined) {
        return err(
          appError("WORKFLOW_RUN_NOT_FOUND", `Workflow run ${id} not found`),
        );
      }
      return ok(rowToRun(row));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError("WORKFLOW_STEP_FAILED", `Failed to read workflow run: ${msg}`),
      );
    }
  }
}
