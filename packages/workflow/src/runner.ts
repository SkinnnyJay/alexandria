/**
 * Step runner: retries, budget enforcement, and WorkflowRun tracking.
 *
 * @packageDocumentation
 */
import type { SessionId } from "@alexandria/domain";
import type { WorkflowRun, WorkflowStep } from "@alexandria/contracts";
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

export async function runStep<TCtx, TIn, TOut>(
  step: StepDefinition<TCtx, TIn, TOut>,
  ctx: TCtx & WorkflowContext,
  input: TIn,
  run: WorkflowRun,
): Promise<Result<StepResult<TOut>>> {
  const maxAttempts = step.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = step.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (run.budgetUsd > 0 && ctx.spentUsd >= run.budgetUsd) {
      return err(
        appError(
          ErrorCode.enum.WORKFLOW_BUDGET_EXCEEDED,
          `Budget of $${run.budgetUsd} exceeded (spent $${ctx.spentUsd})`,
        ),
      );
    }

    const startedAt = new Date().toISOString();
    const startMs = Date.now();

    let result: Result<TOut>;
    try {
      result = await step.run(ctx, input);
    } catch (thrown) {
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      ctx.logger.error({ step: step.name, attempt, err: thrown }, "Step threw");

      const finishedAt = new Date().toISOString();

      if (attempt >= maxAttempts) {
        appendStep(run, {
          name: step.name,
          status: "failed",
          input: input as unknown,
          error: message,
          tokensUsed: 0,
          costUsd: 0,
          startedAt,
          finishedAt,
          attempt,
          maxAttempts,
        });
        return err(appError(ErrorCode.enum.WORKFLOW_STEP_FAILED, message));
      }

      appendStep(run, {
        name: step.name,
        status: "retrying",
        input: input as unknown,
        error: message,
        tokensUsed: 0,
        costUsd: 0,
        startedAt,
        finishedAt,
        attempt,
        maxAttempts,
      });

      await sleep(retryDelayMs * 2 ** (attempt - 1));
      continue;
    }

    const durationMs = Date.now() - startMs;
    const finishedAt = new Date().toISOString();

    if (result.ok) {
      let tokensUsed = 0;
      let costUsd = 0;
      const out = result.value as unknown;
      if (out !== null && typeof out === "object" && "usage" in out) {
        const usage = (
          out as {
            usage?: {
              inputTokens?: number;
              outputTokens?: number;
              estimatedCostUsd?: number;
            };
          }
        ).usage;
        if (usage) {
          tokensUsed = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
          costUsd = usage.estimatedCostUsd ?? 0;
          ctx.spentUsd += costUsd;
          run.totalCostUsd += costUsd;
          run.totalTokensUsed += tokensUsed;
        }
      }

      appendStep(run, {
        name: step.name,
        status: "succeeded",
        input: input as unknown,
        output: result.value as unknown,
        tokensUsed,
        costUsd,
        startedAt,
        finishedAt,
        attempt,
        maxAttempts,
      });

      return ok({
        stepName: step.name,
        attempt,
        output: result.value,
        tokensUsed,
        costUsd,
        durationMs,
      });
    }

    ctx.logger.warn(
      { step: step.name, attempt, error: result.error },
      "Step returned error",
    );

    if (attempt >= maxAttempts) {
      appendStep(run, {
        name: step.name,
        status: "failed",
        input: input as unknown,
        error: result.error.message,
        tokensUsed: 0,
        costUsd: 0,
        startedAt,
        finishedAt,
        attempt,
        maxAttempts,
      });
      return err(result.error);
    }

    appendStep(run, {
      name: step.name,
      status: "retrying",
      input: input as unknown,
      error: result.error.message,
      tokensUsed: 0,
      costUsd: 0,
      startedAt,
      finishedAt,
      attempt,
      maxAttempts,
    });

    await sleep(retryDelayMs * 2 ** (attempt - 1));
  }

  return err(
    appError(
      ErrorCode.enum.WORKFLOW_STEP_FAILED,
      `Step "${step.name}" exhausted all ${maxAttempts} attempts`,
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
