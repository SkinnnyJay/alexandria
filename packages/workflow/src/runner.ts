/**
 * Step runner: retries, budget enforcement, and WorkflowRun tracking.
 *
 * @packageDocumentation
 */
import type { SessionId } from "@alexandria/domain";
import type { WorkflowRun, WorkflowStep } from "@alexandria/contracts";
import { StepStatus } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";
import type { StepDefinition, StepResult } from "./step.js";

/** Minimal logger shape — avoids Ring 1 → Ring 2 dependency on observability. */
export interface WorkflowLogger {
  error(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  info?(obj: unknown, msg?: string): void;
  debug?(obj: unknown, msg?: string): void;
}

export interface WorkflowContext {
  sessionId?: SessionId;
  budgetUsd: number;
  spentUsd: number;
  logger: WorkflowLogger;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 500;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Attempt {
  run: WorkflowRun;
  name: string;
  input: unknown;
  attempt: number;
  maxAttempts: number;
  startedAt: string;
  finishedAt: string;
}

/** Records a failed attempt; returns true when no retries remain. */
function recordFailure(attempt: Attempt, error: string): boolean {
  const { run, ...step } = attempt;
  const exhausted = step.attempt >= step.maxAttempts;
  appendStep(run, {
    ...step,
    status: exhausted ? StepStatus.enum.failed : StepStatus.enum.retrying,
    error,
    tokensUsed: 0,
    costUsd: 0,
  });
  return exhausted;
}

interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number;
}

/** Charges any usage the step output reports to the context and the run. */
function chargeUsage(
  output: unknown,
  ctx: WorkflowContext,
  run: WorkflowRun,
): { tokensUsed: number; costUsd: number } {
  const usage =
    output !== null && typeof output === "object" && "usage" in output
      ? (output as { usage?: Usage }).usage
      : undefined;
  if (!usage) return { tokensUsed: 0, costUsd: 0 };
  const tokensUsed = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  const costUsd = usage.estimatedCostUsd ?? 0;
  ctx.spentUsd += costUsd;
  run.totalCostUsd += costUsd;
  run.totalTokensUsed += tokensUsed;
  return { tokensUsed, costUsd };
}

function budgetExceeded(
  ctx: WorkflowContext,
  run: WorkflowRun,
): Result<never> | undefined {
  if (run.budgetUsd <= 0 || ctx.spentUsd < run.budgetUsd) return undefined;
  return err(
    appError(
      ErrorCode.enum.WORKFLOW_BUDGET_EXCEEDED,
      `Budget of $${run.budgetUsd} exceeded (spent $${ctx.spentUsd})`,
    ),
  );
}

type Executed<TOut> =
  { threw: false; result: Result<TOut> } | { threw: true; message: string };

async function execute<TCtx, TIn, TOut>(
  step: StepDefinition<TCtx, TIn, TOut>,
  ctx: TCtx & WorkflowContext,
  input: TIn,
  attempt: number,
): Promise<Executed<TOut>> {
  try {
    return { threw: false, result: await step.run(ctx, input) };
  } catch (thrown) {
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    ctx.logger.error({ step: step.name, attempt, err: thrown }, "Step threw");
    return { threw: true, message };
  }
}

function succeed<TOut>(
  record: Attempt,
  ctx: WorkflowContext,
  output: TOut,
  durationMs: number,
): Result<StepResult<TOut>> {
  const { run, ...step } = record;
  const { tokensUsed, costUsd } = chargeUsage(output, ctx, run);
  appendStep(run, {
    ...step,
    status: StepStatus.enum.succeeded,
    output,
    tokensUsed,
    costUsd,
  });
  return ok({
    stepName: step.name,
    attempt: step.attempt,
    output,
    tokensUsed,
    costUsd,
    durationMs,
  });
}

/** Records the failure and returns the final result, or undefined to retry. */
function fail<TOut>(
  record: Attempt,
  ctx: WorkflowContext,
  executed: Executed<TOut>,
): Result<never> | undefined {
  if (executed.threw) {
    return recordFailure(record, executed.message)
      ? err(appError(ErrorCode.enum.WORKFLOW_STEP_FAILED, executed.message))
      : undefined;
  }
  if (executed.result.ok) return undefined;
  const { error } = executed.result;
  ctx.logger.warn(
    { step: record.name, attempt: record.attempt, error },
    "Step returned error",
  );
  return recordFailure(record, error.message) ? err(error) : undefined;
}

export async function runStep<TCtx, TIn, TOut>(
  step: StepDefinition<TCtx, TIn, TOut>,
  ctx: TCtx & WorkflowContext,
  input: TIn,
  run: WorkflowRun,
): Promise<Result<StepResult<TOut>>> {
  const maxAttempts = step.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = step.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const { name } = step;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const overBudget = budgetExceeded(ctx, run);
    if (overBudget !== undefined) return overBudget;

    const startedAt = new Date().toISOString();
    const startMs = Date.now();
    const executed = await execute(step, ctx, input, attempt);
    const record: Attempt = {
      run,
      name,
      input,
      attempt,
      maxAttempts,
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    if (!executed.threw && executed.result.ok) {
      const durationMs = Date.now() - startMs;
      return succeed(record, ctx, executed.result.value, durationMs);
    }
    const failed = fail(record, ctx, executed);
    if (failed !== undefined) return failed;

    await sleep(retryDelayMs * 2 ** (attempt - 1));
  }

  return err(
    appError(
      ErrorCode.enum.WORKFLOW_STEP_FAILED,
      `Step "${name}" exhausted all ${maxAttempts} attempts`,
    ),
  );
}

function appendStep(run: WorkflowRun, step: WorkflowStep): void {
  const idx = run.steps.findIndex((s) => s.name === step.name);
  if (idx >= 0) {
    run.steps[idx] = step;
  } else {
    run.steps.push(step);
  }
}
