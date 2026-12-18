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
import { DEFAULT_LLM_CALL_TIMEOUT_MS } from "@alexandria/domain";
import { ok, err, appError, ErrorCode, errorMessage } from "@alexandria/errors";

const MODEL_COSTS_PER_M: Record<string, { input: number; output: number }> = {
  // Anthropic prices verified 2026-08-22.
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

  "gpt-4o": { input: 5.0, output: 15.0 },
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  o1: { input: 15.0, output: 60.0 },
  "o1-mini": { input: 3.0, output: 12.0 },
  "o3-mini": { input: 1.1, output: 4.4 },

  "gemini-2.0-flash": { input: 0.1, output: 0.4 },
  "gemini-1.5-pro": { input: 3.5, output: 10.5 },
};

const TOKENS_PER_MILLION = 1_000_000;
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
  return (inputTokens * p.input + outputTokens * p.output) / TOKENS_PER_MILLION;
}

export class VercelAiAdapter implements LlmPort {
  constructor(
    private readonly model: LanguageModel,
    private readonly modelId: string,
    private readonly fallbackCostPerMillionUsd?: number,
    private readonly timeoutMs: number = DEFAULT_LLM_CALL_TIMEOUT_MS,
  ) {}

  async complete(request: ModelRequest): Promise<Result<ModelResponse>> {
    try {
      return this.toResponse(await this.generate(request));
    } catch (e: unknown) {
      const msg = errorMessage(e);
      return err(
        appError(
          ErrorCode.enum.LLM_GENERATION_FAILED,
          `LLM call failed: ${msg}`,
        ),
      );
    }
  }

  private generate(request: ModelRequest) {
    const messages = request.messages.map((m) => ({
      role: m.role as "system" | "user" | "assistant",
      content: m.content,
    }));
    return generateText({
      model: this.model,
      messages,
      maxOutputTokens: request.maxTokens,
      temperature: request.temperature,
      // A hung provider call would hold the spend queue for every other call.
      abortSignal: AbortSignal.timeout(this.timeoutMs),
      ...(request.stop !== undefined ? { stopSequences: request.stop } : {}),
    });
  }

  private toResponse(
    result: Awaited<ReturnType<typeof generateText>>,
  ): Result<ModelResponse> {
    const inputTokens = result.usage?.inputTokens ?? 0;
    const outputTokens = result.usage?.outputTokens ?? 0;
    const estimatedCostUsd = estimateCost(
      this.modelId,
      inputTokens,
      outputTokens,
      this.fallbackCostPerMillionUsd,
    );
    // Fail closed: never report $0 for an unknown model.
    if (estimatedCostUsd === undefined) {
      return err(
        appError(
          ErrorCode.enum.LLM_GENERATION_FAILED,
          `Unknown model pricing for "${this.modelId}". ` +
            `Set llm.fallbackCostPerMillionUsd when using budgetUsd > 0.`,
        ),
      );
    }

    return ok({
      content: result.text,
      usage: { inputTokens, outputTokens, estimatedCostUsd },
      model: this.modelId,
      truncated: result.finishReason === "length",
    });
  }
}
