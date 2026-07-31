/**
 * Step definition and result types for the workflow engine.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";

export interface StepDefinition<TCtx, TIn, TOut> {
  name: string;
  run(ctx: TCtx, input: TIn): Promise<Result<TOut>>;
  maxAttempts?: number;
  retryDelayMs?: number;
}

export interface StepResult<TOut> {
  stepName: string;
  attempt: number;
  output: TOut;
  tokensUsed: number;
  costUsd: number;
  durationMs: number;
}
