/**
 * Per-session LLM usage accounting.
 *
 * AsyncLocalStorage scopes spend to the tool call that incurred it, so concurrent
 * sessions are not charged for each other.
 *
 * @packageDocumentation
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { LlmPort } from "@alexandria/adapter-llm";
import type { SpendLedger } from "@alexandria/adapter-llm";
import type { EmbeddingPort } from "@alexandria/application";
import { err, appError, ErrorCode } from "@alexandria/errors";

export interface UsageTotals {
  tokens: number;
  costUsd: number;
}

const USD_DECIMALS = 4;
const TOKENS_PER_MILLION = 1_000_000;

const storage = new AsyncLocalStorage<UsageTotals>();

/** Run `fn` with a fresh usage accumulator visible to nested LLM calls. */
export function runWithUsage<T>(
  fn: (totals: UsageTotals) => Promise<T>,
): Promise<T> {
  const totals: UsageTotals = { tokens: 0, costUsd: 0 };
  return storage.run(totals, () => fn(totals));
}

/**
 * Add one completion's usage to the enclosing accumulator.
 * A no-op outside `runWithUsage` — background work is not charged to a session.
 */
export function recordUsage(tokens: number, costUsd: number): void {
  const totals = storage.getStore();
  if (totals === undefined) return;
  if (Number.isFinite(tokens)) totals.tokens += tokens;
  if (Number.isFinite(costUsd)) totals.costUsd += costUsd;
}

/** Wrap an LlmPort so every successful completion is charged to the session. */
export function meterUsage(inner: LlmPort): LlmPort {
  return {
    async complete(request) {
      const result = await inner.complete(request);
      if (result.ok) {
        const { inputTokens, outputTokens, estimatedCostUsd } =
          result.value.usage;
        recordUsage(inputTokens + outputTokens, estimatedCostUsd);
      }
      return result;
    },
  };
}

/**
 * Wrap an EmbeddingPort so its spend is visible and capped like completions.
 *
 * `costPerMillionTokens` is deliberately not defaulted: guessing a provider's
 * price would produce a confidently wrong number. Without it, tokens are still
 * counted and reported — only the USD figure and the cap are skipped.
 */
export function meterEmbedding(
  inner: EmbeddingPort,
  options: { ledger?: SpendLedger; costPerMillionTokens?: number } = {},
): EmbeddingPort {
  const { ledger, costPerMillionTokens } = options;
  const priced = costPerMillionTokens !== undefined && costPerMillionTokens > 0;

  const embedWithinBudget = async (
    texts: string[],
  ): ReturnType<EmbeddingPort["embed"]> => {
    if (priced && ledger?.exhausted() === true) {
      return err(
        appError(
          ErrorCode.enum.LLM_BUDGET_EXCEEDED,
          `Budget of $${ledger.cap.toFixed(USD_DECIMALS)} USD exhausted ` +
            `(spent $${ledger.spent.toFixed(USD_DECIMALS)}); embeddings are billed against it`,
        ),
      );
    }

    const result = await inner.embed(texts);
    if (result.ok && result.value.tokens !== undefined) {
      const cost = priced
        ? (result.value.tokens / TOKENS_PER_MILLION) * costPerMillionTokens
        : 0;
      if (priced) ledger?.charge(cost);
      recordUsage(result.value.tokens, cost);
    }
    return result;
  };

  return {
    dimensions: inner.dimensions,
    model: inner.model,
    algorithm: inner.algorithm,
    // Priced embeddings share the completions queue so the check and the
    // charge are atomic; unpriced ones cannot move the ledger.
    embed: (texts) =>
      priced && ledger !== undefined
        ? ledger.runCapped(() => embedWithinBudget(texts))
        : embedWithinBudget(texts),
  };
}
