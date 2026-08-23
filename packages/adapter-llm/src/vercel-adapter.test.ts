import { describe, it, expect, vi, beforeEach } from "vitest";
import { generateText } from "ai";
import type { LanguageModel } from "ai";
import {
  estimateCost,
  normalizeModelId,
  VercelAiAdapter,
} from "./vercel-adapter.js";

vi.mock("ai", () => ({ generateText: vi.fn() }));

const generateTextMock = vi.mocked(generateText);
const request = {
  model: "unused",
  messages: [{ role: "user" as const, content: "hi" }],
  maxTokens: 16,
  temperature: 0,
};

describe("normalizeModelId", () => {
  it("strips a trailing snapshot pin or -latest alias", () => {
    expect(normalizeModelId("claude-sonnet-4-5-20250929")).toBe(
      "claude-sonnet-4-5",
    );
    expect(normalizeModelId("gpt-4o-2024-08-06")).toBe("gpt-4o");
    expect(normalizeModelId("claude-haiku-4-5-20251001")).toBe(
      "claude-haiku-4-5",
    );
  });

  it("leaves an id with no pin or alias untouched", () => {
    expect(normalizeModelId("gpt-4o-mini")).toBe("gpt-4o-mini");
  });
});

describe("estimateCost", () => {
  it("uses known model table", () => {
    const cost = estimateCost("claude-sonnet-4-5", 1_000_000, 0);
    expect(cost).toBe(3.0);
  });

  it("prices a dated snapshot id identically to its family alias", () => {
    const alias = estimateCost("claude-sonnet-4-5", 1_000_000, 1_000_000);
    const pinned = estimateCost(
      "claude-sonnet-4-5-20250929",
      1_000_000,
      1_000_000,
    );
    expect(pinned).toBe(alias);
    expect(pinned).toBe(18.0);
  });

  it("resolves a -latest alias to its family", () => {
    // Real id family: claude-haiku-4-5-{latest,20251001} -> claude-haiku-4-5.
    const cost = estimateCost("claude-haiku-4-5-latest", 1_000_000, 1_000_000);
    expect(cost).toBeCloseTo(6.0, 10);
  });

  it("prices the current Opus tier at $5/$25, not the retired $15/$75", () => {
    // Regression guard: the table shipped Opus at $15/$75, a 3x overcharge that
    // trips the budget cap early and silently degrades to OfflineCompiler.
    expect(estimateCost("claude-opus-5", 1_000_000, 0)).toBe(5.0);
    expect(estimateCost("claude-opus-5", 0, 1_000_000)).toBe(25.0);
    expect(estimateCost("claude-opus-4-8", 1_000_000, 1_000_000)).toBe(30.0);
  });

  it("does not price any retired model id", () => {
    // These retired on 2026-02-19. A table entry for a dead model is dead
    // weight at best; at worst it shadows the live id that replaced it.
    for (const retired of ["claude-3-5-haiku", "claude-3-7-sonnet"]) {
      expect(estimateCost(retired, 1_000_000, 1_000_000)).toBeUndefined();
    }
  });

  it("splits input and output rates rather than blending them", () => {
    const inputOnly = estimateCost("claude-sonnet-4-5", 1_000_000, 0);
    const outputOnly = estimateCost("claude-sonnet-4-5", 0, 1_000_000);
    expect(inputOnly).toBe(3.0);
    expect(outputOnly).toBe(15.0);
  });

  it("prices an unknown family at the blended fallback rate for both directions", () => {
    const cost = estimateCost("my-custom-model", 1_000_000, 1_000_000, 5);
    expect(cost).toBe(10);
    // Distinguishable from a table hit: the table splits input/output, the
    // fallback charges the same rate for each.
    expect(cost).not.toBe(
      estimateCost("claude-sonnet-4-5", 1_000_000, 1_000_000),
    );
    expect(estimateCost("my-custom-model", 1_000_000, 0, 5)).toBe(
      estimateCost("my-custom-model", 0, 1_000_000, 5),
    );
  });

  it("returns undefined for unknown models without fallback (never $0)", () => {
    const cost = estimateCost("my-custom-model", 1_000_000, 1_000_000);
    expect(cost).toBeUndefined();
    expect(cost).not.toBe(0);
  });

  it("does not let a prefix of a table key inherit that key's price", () => {
    // "gpt-4o-supreme" starts with the table key "gpt-4o" but is a different
    // model: normalization strips suffixes only, so this must miss the table.
    expect(
      estimateCost("gpt-4o-supreme", 1_000_000, 1_000_000),
    ).toBeUndefined();
    expect(estimateCost("gpt-4o-supreme", 1_000_000, 0, 1)).toBe(1);
  });
});

describe("VercelAiAdapter", () => {
  beforeEach(() => {
    generateTextMock.mockReset();
    generateTextMock.mockResolvedValue({
      text: "hello",
      usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 },
      finishReason: "stop",
    } as unknown as Awaited<ReturnType<typeof generateText>>);
  });

  it("fails with LLM_GENERATION_FAILED when pricing is unknown and no fallback is set", async () => {
    const adapter = new VercelAiAdapter({} as LanguageModel, "my-custom-model");

    const result = await adapter.complete(request);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("LLM_GENERATION_FAILED");
      expect(result.error.message).toContain(
        'Unknown model pricing for "my-custom-model"',
      );
    }
  });

  it("prices a pinned snapshot id from the family table", async () => {
    const adapter = new VercelAiAdapter(
      {} as LanguageModel,
      "claude-sonnet-4-5-20250929",
    );

    const result = await adapter.complete(request);

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.usage.estimatedCostUsd).toBe(18.0);
  });
});
