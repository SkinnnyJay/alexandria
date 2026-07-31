/**
 * Provider factory: creates an LlmPort from an AlexandriaConfig.
 *
 * Reads API keys from environment variables:
 *   ANTHROPIC_API_KEY, OPENAI_API_KEY, GOOGLE_GENERATIVE_AI_API_KEY
 *
 * @packageDocumentation
 */
import { anthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { google } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import type { LlmProviderConfig } from "@alexandria/config";
import { resolveLlmBaseUrl } from "@alexandria/config";
import { VercelAiAdapter } from "./vercel-adapter.js";
import { BudgetGuard } from "./budget-guard.js";
import type { LlmPort } from "./port.js";

/**
 * Create an LlmPort from a provider config.
 * Wraps it in a BudgetGuard if budgetUsd > 0.
 */
export function createLlmPort(config: LlmProviderConfig): LlmPort {
  const model = createLanguageModel(config);
  const adapter = new VercelAiAdapter(
    model,
    config.model,
    config.fallbackCostPerMillionUsd,
  );

  if (config.budgetUsd > 0) {
    return new BudgetGuard(adapter, config.budgetUsd);
  }
  return adapter;
}

function createLanguageModel(config: LlmProviderConfig): LanguageModel {
  switch (config.provider) {
    case "anthropic":
      return anthropic(config.model);

    case "openai": {
      const baseURL = resolveLlmBaseUrl(config);
      return createOpenAI(baseURL !== undefined ? { baseURL } : {})(config.model);
    }

    case "google":
      return google(config.model);

    case "ollama": {
      const baseURL = resolveLlmBaseUrl(config)!;
      return createOpenAI({
        baseURL,
        apiKey: "ollama",
      })(config.model);
    }

    default: {
      const exhaustive: never = config.provider;
      throw new Error(`Unknown LLM provider: ${exhaustive as string}`);
    }
  }
}
