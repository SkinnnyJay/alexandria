import { describe, expect, it, vi } from "vitest";
import { ok } from "@alexandria/errors";
import type { LlmPort } from "./port.js";
import { BudgetGuard } from "./budget-guard.js";

const request = {
  model: "test-model",
  messages: [{ role: "user" as const, content: "hello" }],
  maxTokens: 32,
  temperature: 0,
};

describe("BudgetGuard", () => {
  it("forwards successful requests and tracks their measured cost", async () => {
    const complete = vi.fn().mockResolvedValue(
      ok({
        content: "hello",
        usage: { inputTokens: 1, outputTokens: 1, estimatedCostUsd: 0.25 },
      }),
    );
    const guard = new BudgetGuard({ complete } as LlmPort, 1);

    const result = await guard.complete(request);

    expect(result.ok).toBe(true);
    expect(complete).toHaveBeenCalledWith(request);
    expect(guard.spent).toBe(0.25);
    expect(guard.remaining).toBe(0.75);
  });

  it("fails closed after the measured budget is exhausted", async () => {
    const complete = vi.fn().mockResolvedValue(
      ok({
        content: "hello",
        usage: { inputTokens: 1, outputTokens: 1, estimatedCostUsd: 1 },
      }),
    );
    const guard = new BudgetGuard({ complete } as LlmPort, 1);

    await guard.complete(request);
    const blocked = await guard.complete(request);

    expect(blocked).toMatchObject({ ok: false });
    if (!blocked.ok) expect(blocked.error.code).toBe("LLM_BUDGET_EXCEEDED");
    expect(complete).toHaveBeenCalledTimes(1);
  });

  it("ignores a non-finite cost instead of permanently disabling the cap", async () => {
    const complete = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          content: "hello",
          usage: {
            inputTokens: 1,
            outputTokens: 1,
            estimatedCostUsd: Number.NaN,
          },
        }),
      )
      .mockResolvedValue(
        ok({
          content: "hello",
          usage: { inputTokens: 1, outputTokens: 1, estimatedCostUsd: 1 },
        }),
      );
    const guard = new BudgetGuard({ complete } as LlmPort, 1);

    await guard.complete(request);
    // NaN must not have poisoned the ledger, or `spentUsd >= budgetUsd` would
    // be false forever and the cap would never fire again.
    expect(guard.spent).toBe(0);
    expect(Number.isFinite(guard.spent)).toBe(true);

    await guard.complete(request);
    const blocked = await guard.complete(request);

    expect(blocked).toMatchObject({ ok: false });
    if (!blocked.ok) expect(blocked.error.code).toBe("LLM_BUDGET_EXCEEDED");
    expect(complete).toHaveBeenCalledTimes(2);
  });

  it("ignores an infinite cost rather than exhausting the cap on it", async () => {
    const complete = vi.fn().mockResolvedValue(
      ok({
        content: "hello",
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          estimatedCostUsd: Number.POSITIVE_INFINITY,
        },
      }),
    );
    const guard = new BudgetGuard({ complete } as LlmPort, 1);

    await guard.complete(request);

    expect(guard.spent).toBe(0);
    expect(guard.remaining).toBe(1);
  });
});
