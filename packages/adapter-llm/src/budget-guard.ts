/**
 * BudgetGuard: wraps any LlmPort to enforce a process-lifetime spend limit
 * for this port instance (one per createContainer / createLlmPort).
 *
 * Workflow `ctx.spentUsd` is a separate per-run ledger for WorkflowRun reporting.
 * Hard enforcement of USD caps happens here at the LLM boundary; workflow budget
 * additionally blocks steps when WorkflowRun.budgetUsd is set.
 *
 * @packageDocumentation
 */
import type { LlmPort } from "./port.js";
import type { ModelRequest, ModelResponse } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, appError } from "@alexandria/errors";

export class BudgetGuard implements LlmPort {
  private spentUsd = 0;

  constructor(
    private readonly inner: LlmPort,
    private readonly budgetUsd: number,
  ) {}

  get spent(): number { return this.spentUsd; }
  get remaining(): number { return this.budgetUsd - this.spentUsd; }

  async complete(request: ModelRequest): Promise<Result<ModelResponse>> {
    if (this.budgetUsd > 0 && this.spentUsd >= this.budgetUsd) {
      return err(
        appError(
          "LLM_BUDGET_EXCEEDED",
          `Budget of $${this.budgetUsd.toFixed(4)} USD exhausted (spent $${this.spentUsd.toFixed(4)})`,
        ),
      );
    }

    const result = await this.inner.complete(request);
    if (result.ok) {
      this.spentUsd += result.value.usage.estimatedCostUsd;
    }
    return result;
  }
}
