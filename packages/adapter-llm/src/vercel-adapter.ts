/**
 * VercelAiAdapter: wraps any Vercel AI SDK LanguageModel to implement LlmPort.
 *
 * @packageDocumentation
 */
import { generateText } from "ai";
import type { LanguageModel } from "ai";
import type { LlmPort } from "./port.js";
import type { ModelRequest, ModelResponse } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";

/**
 * Pricing per million tokens (input, output).
 *
 * Keyed by **model family** — the key a real model id reduces to after
 * {@link normalizeModelId} strips its snapshot/alias suffix. So
 * `claude-sonnet-4-5-20250929` and `gpt-4o-2024-08-06` both hit this table.
 * Unknown families fall back to the blended `fallbackCostPerMillionUsd` rate
 * (config requires it whenever budgetUsd > 0).
 *
 * This table backs a hard spend cap, so a stale entry is a real cost bug: too
 * low and the cap is exceeded, too high and compilation silently degrades to
 * `OfflineCompiler`. Re-check it against the published pricing page when adding
 * a provider or a model family, and delete retired models rather than leaving
 * them to shadow a live id.
 */
const MODEL_COSTS_PER_M: Record<string, { input: number; output: number }> = {
  // Anthropic — verified 2026-08-22 against the published model catalogue.
  // Opus-tier is $5/$25; it was $15/$75 only on Opus 4.1 and earlier.
  "claude-fable-5": { input: 10.0, output: 50.0 },
  "claude-opus-5": { input: 5.0, output: 25.0 },
  "claude-opus-4-8": { input: 5.0, output: 25.0 },
  "claude-opus-4-7": { input: 5.0, output: 25.0 },
  "claude-opus-4-6": { input: 5.0, output: 25.0 },
  "claude-opus-4-5": { input: 5.0, output: 25.0 },
  "claude-sonnet-5": { input: 3.0, output: 15.0 },
  "claude-sonnet-4-6": { input: 3.0, output: 15.0 },
  "claude-sonnet-4-5": { input: 3.0, output: 15.0 },
  "claude-haiku-4-5": { input: 1.0, output: 5.0 },

  // OpenAI
  "gpt-4o": { input: 5.0, output: 15.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  o1: { input: 15.0, output: 60.0 },
  "o1-mini": { input: 3.0, output: 12.0 },
  "o3-mini": { input: 1.1, output: 4.4 },

  // Google
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gemini-1.5-pro": { input: 3.5, output: 10.5 },
};

/** Trailing snapshot pin (`-20250929`, `-2024-08-06`) or moving alias (`-latest`). */
const MODEL_ID_SUFFIX = /-(?:latest|\d{8}|\d{4}-\d{2}-\d{2})$/;

/**
 * Reduce a provider model id to its pricing family key.
 *
 * Suffix stripping only — never prefix matching: `gpt-4o-mini` must not price
 * as `gpt-4o`, so a cheap model can never inherit an expensive family's rate.
 * A single trailing pin/alias is removed; everything else is left intact.
 */
export function normalizeModelId(modelId: string): string {
  return modelId.replace(MODEL_ID_SUFFIX, "");
}

/**
 * Resolve per-million input/output rates for a model id.
 *
 * Returns the table entry for a known family, `{ input: f, output: f }` for the
 * configured blended fallback, or `undefined` when neither is available —
 * callers must treat `undefined` as "cost unknown", never as $0.
 */
function lookupPrice(
  modelId: string,
  fallbackPerMillion?: number,
): { input: number; output: number } | undefined {
  const known = MODEL_COSTS_PER_M[normalizeModelId(modelId)];
  if (known) return known;
  if (fallbackPerMillion !== undefined && fallbackPerMillion > 0) {
    return { input: fallbackPerMillion, output: fallbackPerMillion };
  }
  return undefined;
}

export function estimateCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  fallbackCostPerMillionUsd?: number,
): number | undefined {
  const p = lookupPrice(modelId, fallbackCostPerMillionUsd);
  if (p === undefined) return undefined;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

export class VercelAiAdapter implements LlmPort {
  constructor(
    private readonly model: LanguageModel,
    private readonly modelId: string,
    private readonly fallbackCostPerMillionUsd?: number,
  ) {}

  async complete(request: ModelRequest): Promise<Result<ModelResponse>> {
    try {
      const messages = request.messages.map((m) => ({
        role: m.role as "system" | "user" | "assistant",
        content: m.content,
      }));

      const result = await generateText({
        model: this.model,
        messages,
        maxOutputTokens: request.maxTokens,
        temperature: request.temperature,
        ...(request.stop !== undefined ? { stopSequences: request.stop } : {}),
      });

      const inputTokens = result.usage?.inputTokens ?? 0;
      const outputTokens = result.usage?.outputTokens ?? 0;
      const estimatedCostUsd = estimateCost(
        this.modelId,
        inputTokens,
        outputTokens,
        this.fallbackCostPerMillionUsd,
      );
      // Fail closed: refuse to report $0 for unknown models when no fallback configured.
      // Callers with budget must set fallbackCostPerMillionUsd (enforced by config schema).
      if (estimatedCostUsd === undefined) {
        return err(
          appError(
            "LLM_GENERATION_FAILED",
            `Unknown model pricing for "${this.modelId}". ` +
              `Set llm.fallbackCostPerMillionUsd when using budgetUsd > 0.`,
          ),
        );
      }

      const response: ModelResponse = {
        content: result.text,
        usage: {
          inputTokens,
          outputTokens,
          estimatedCostUsd,
        },
        model: this.modelId,
        truncated: result.finishReason === "length",
      };

      return ok(response);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("LLM_GENERATION_FAILED", `LLM call failed: ${msg}`));
    }
  }
}
