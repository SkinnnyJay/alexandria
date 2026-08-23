/**
 * Per-session LLM usage accounting.
 *
 * `Session.totalTokensUsed` / `totalCostUsd` used to be inserted as literal
 * zeros and never updated, so the audit trail reported `$0.0000` for every
 * session regardless of what was spent. The spend is known at the LLM
 * boundary, which has no idea which session it is serving — and a server
 * transport can have several sessions open at once, so a global before/after
 * delta would charge each of them for the others.
 *
 * AsyncLocalStorage closes that gap: `withSession` opens an accumulator for the
 * duration of one tool call, and every LLM completion inside it — however deep
 * — adds to that accumulator and no other.
 *
 * @packageDocumentation
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { LlmPort } from "@alexandria/adapter-llm";
import type { SpendLedger } from "@alexandria/adapter-llm";
import type { EmbeddingPort } from "@alexandria/application";
import { err, appError } from "@alexandria/errors";

export interface UsageTotals {
  tokens: number;
  costUsd: number;
}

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

  return {
    dimensions: inner.dimensions,
    model: inner.model,
    algorithm: inner.algorithm,
    async embed(texts) {
      // Only refuse when embeddings are actually priced: an unpriced provider
      // can never move the ledger, so blocking on it would strand the vault
      // the moment completions exhausted the budget.
      if (priced && ledger?.exhausted() === true) {
        return err(
          appError(
            "LLM_BUDGET_EXCEEDED",
            `Budget of $${ledger.cap.toFixed(4)} USD exhausted ` +
              `(spent $${ledger.spent.toFixed(4)}); embeddings are billed against it`,
          ),
        );
      }

      const result = await inner.embed(texts);
      if (result.ok && result.value.tokens !== undefined) {
        const cost = priced
          ? (result.value.tokens / 1_000_000) * costPerMillionTokens
          : 0;
        if (priced) ledger?.charge(cost);
        recordUsage(result.value.tokens, cost);
      }
      return result;
    },
  };
}
