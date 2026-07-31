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
 * Pricing per million tokens (input, output) for known models.
 * Unknown models use fallbackCostPerMillionUsd (required when budget > 0).
 */
const MODEL_COSTS_PER_M: Record<string, { input: number; output: number }> = {
  "claude-opus-4-5": { input: 15.0, output: 75.0 },
  "claude-sonnet-4-5": { input: 3.0, output: 15.0 },
  "claude-haiku-3-5": { input: 0.8, output: 4.0 },
  "claude-opus-4-0": { input: 15.0, output: 75.0 },
  "claude-sonnet-3-7": { input: 3.0, output: 15.0 },
  "gpt-4o": { input: 5.0, output: 15.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "o1": { input: 15.0, output: 60.0 },
  "o1-mini": { input: 3.0, output: 12.0 },
  "o3-mini": { input: 1.1, output: 4.4 },
  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gemini-1.5-pro": { input: 3.5, output: 10.5 },
};

export function estimateCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
  fallbackCostPerMillionUsd?: number,
): number {
  const p = MODEL_COSTS_PER_M[modelId];
  if (p) {
    return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
  }
  if (fallbackCostPerMillionUsd !== undefined && fallbackCostPerMillionUsd > 0) {
    return ((inputTokens + outputTokens) * fallbackCostPerMillionUsd) / 1_000_000;
  }
  // Fail closed: refuse to report $0 for unknown models when no fallback configured.
  // Callers with budget must set fallbackCostPerMillionUsd (enforced by config schema).
  return Number.NaN;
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
      if (Number.isNaN(estimatedCostUsd)) {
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
