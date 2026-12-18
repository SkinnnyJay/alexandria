/**
 * BudgetGuard: wraps any LlmPort to enforce a USD spend cap.
 *
 * Scope: the cap is **cumulative for the lifetime of this BudgetGuard
 * instance** — not per request, and not per workflow run. The composition root
 * builds one guard per container (createContainer / createLlmPort), so in
 * practice that means:
 *   - server transports (api / mcp / ws): one container per process, so the cap
 *     is a per-process lifetime cap. Once it is exhausted the process serves
 *     every later request from OfflineCompiler until it is restarted.
 *   - cli: one container per invocation, so each invocation gets a fresh cap.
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
import { err, appError, ErrorCode } from "@alexandria/errors";
import { SpendLedger } from "./spend-ledger.js";

const USD_DECIMALS = 4;

export class BudgetGuard implements LlmPort {
  private readonly ledger: SpendLedger;

  /**
   * `ledger` is shared with anything else that spends against the same cap —
   * notably embeddings. Omit it and the guard keeps its own, which is the
   * completions-only behaviour.
   */
  constructor(
    private readonly inner: LlmPort,
    budgetUsd: number,
    ledger?: SpendLedger,
  ) {
    this.ledger = ledger ?? new SpendLedger(budgetUsd);
  }

  get spent(): number {
    return this.ledger.spent;
  }
  get remaining(): number {
    return this.ledger.remaining;
  }

  /** Capped calls are serialised on the shared ledger; see `SpendLedger.runCapped`. */
  complete(request: ModelRequest): Promise<Result<ModelResponse>> {
    return this.ledger.runCapped(() => this.completeWithinBudget(request));
  }

  private async completeWithinBudget(
    request: ModelRequest,
  ): Promise<Result<ModelResponse>> {
    if (this.ledger.exhausted()) {
      return err(
        appError(
          ErrorCode.enum.LLM_BUDGET_EXCEEDED,
          `Budget of $${this.ledger.cap.toFixed(USD_DECIMALS)} USD exhausted ` +
            `(spent $${this.ledger.spent.toFixed(USD_DECIMALS)})`,
        ),
      );
    }

    const result = await this.inner.complete(request);
    if (result.ok) {
      this.ledger.charge(result.value.usage.estimatedCostUsd);
    }
    return result;
  }
}
