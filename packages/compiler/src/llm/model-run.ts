import type { WorkflowRun } from "@alexandria/contracts";
import { WorkflowRunStatus } from "@alexandria/contracts";
import { newWorkflowRunId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import type { WorkflowContext } from "@alexandria/workflow";
import { runStep } from "@alexandria/workflow";

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 200;

const workflowLogger = {
  error(_obj: unknown, _msg?: string): void {},
  warn(_obj: unknown, _msg?: string): void {},
};

/** Called with each finished run so the composition root can persist it. */
export type WorkflowRunSink = (run: WorkflowRun) => void | Promise<void>;

export type ModelInvoke = (req: {
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  maxTokens: number;
  temperature: number;
}) => Promise<
  Result<{
    content: string;
    usage?: {
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
    };
  }>
>;

export function newWorkflowRun(
  workflowName: string,
  triggerInput: unknown,
  budgetUsd: number,
): WorkflowRun {
  return {
    id: newWorkflowRunId(),
    schemaVersion: 1,
    workflowName,
    status: WorkflowRunStatus.enum.running,
    steps: [],
    triggerInput,
    totalTokensUsed: 0,
    totalCostUsd: 0,
    budgetUsd,
    startedAt: new Date().toISOString(),
  };
}

export async function finishRun(
  sink: WorkflowRunSink | undefined,
  run: WorkflowRun,
  status: WorkflowRun["status"],
  error?: string,
): Promise<void> {
  if (sink === undefined) return;
  try {
    await sink({
      ...run,
      status,
      finishedAt: new Date().toISOString(),
      ...(error !== undefined ? { error } : {}),
    });
  } catch {
    // Recording a run must never fail the compile.
  }
}

/** One model call as a retried, budgeted workflow step. */
export function runModelStep(
  invoke: ModelInvoke,
  request: Parameters<ModelInvoke>[0],
  run: WorkflowRun,
) {
  const ctx: WorkflowContext = {
    budgetUsd: run.budgetUsd,
    spentUsd: 0,
    logger: workflowLogger,
  };
  return runStep(
    {
      name: run.workflowName,
      maxAttempts: MAX_ATTEMPTS,
      retryDelayMs: RETRY_DELAY_MS,
      run: (_stepCtx, _input) => invoke(request),
    },
    ctx,
    null,
    run,
  );
}
