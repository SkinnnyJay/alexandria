# ADR-011: Dual Budget Ledgers (Process vs Per-Run)

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-31

### Context

LLM spend must be capped for the process (safety) and reported per workflow run (audit). A single counter cannot do both without losing one of those properties.

### Decision

Keep two ledgers that both charge from `ModelUsage.estimatedCostUsd`:

| Ledger                     | Location                       | Scope                                      | Behavior                                                                                 |
| -------------------------- | ------------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `BudgetGuard`              | `adapter-llm` around `LlmPort` | Process-lifetime (one per `createLlmPort`) | Hard fail `LLM_BUDGET_EXCEEDED` before `complete`                                        |
| `WorkflowContext.spentUsd` | `workflow` runner              | Single `WorkflowRun`                       | Soft block `WORKFLOW_BUDGET_EXCEEDED` before next step; feeds `WorkflowRun.totalCostUsd` |

`llm.fallbackCostPerMillionUsd` is required when `budgetUsd > 0` so unknown models never price at `$0`.

Each finished run is written to `workflow_runs`, and `KnowledgePatch.workflowRunId` points at it — so `alex patch:show` can report what a patch cost to generate and how many attempts it took. Step inputs and outputs are dropped on the way in: the ledger is an audit record, not a transcript store.

Per-session spend is a third view of the same charges, recorded on `sessions.total_cost_usd` by `withSession` (see `packages/runtime/src/usage-context.ts`). It answers "what did this tool call cost", where the run ledger answers "what did this patch cost".

Embeddings charge the same cap. `SpendLedger` is created once per container and shared by
`BudgetGuard` (completions) and `meterEmbedding` (embeddings), so `llm.budgetUsd` bounds both —
`EmbeddingPort.embed` returns the provider's token count alongside the vectors.

Converting those tokens to dollars needs a price, and Alexandria does not ship one: a guessed
figure would put a confidently wrong number in the audit trail. Set
`search.embeddingCostPerMillionTokens` from your provider's pricing to charge embeddings against
the budget. Left unset, embedding tokens are still counted and reported on the session; only the
USD figure and the cap are skipped — and an unpriced embedder is never blocked by an exhausted
cap, since it cannot have contributed to it.

### Consequences

- Compiler claim/patch workflows may reset `ctx.spentUsd` per run while the process guard keeps accumulating
- Unifying into one hierarchical ledger is a future option; not required for correctness of either gate
- Transport rate limits use `RATE_LIMITED`, not budget codes
