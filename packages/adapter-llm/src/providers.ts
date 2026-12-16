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
import { LlmProvider, resolveLlmBaseUrl } from "@alexandria/config";
import { VercelAiAdapter } from "./vercel-adapter.js";
import { BudgetGuard } from "./budget-guard.js";
import type { SpendLedger } from "./spend-ledger.js";
import type { LlmPort } from "./port.js";

/**
 * Create an LlmPort from a provider config.
 *
 * Wrapped in a BudgetGuard when `budgetUsd > 0`. Pass `ledger` to share the
 * cap with everything else that spends in the same container — embeddings in
 * particular, which would otherwise bill outside it entirely.
 */
export function createLlmPort(
  config: LlmProviderConfig,
  ledger?: SpendLedger,
): LlmPort {
  const model = createLanguageModel(config);
  const adapter = new VercelAiAdapter(
    model,
    config.model,
    config.fallbackCostPerMillionUsd,
  );

  if (config.budgetUsd > 0) {
    return new BudgetGuard(adapter, config.budgetUsd, ledger);
  }
  return adapter;
}

function createLanguageModel(config: LlmProviderConfig): LanguageModel {
  switch (config.provider) {
    case LlmProvider.enum.anthropic:
      return anthropic(config.model);

    case LlmProvider.enum.openai: {
      const baseURL = resolveLlmBaseUrl(config);
      return createOpenAI(baseURL !== undefined ? { baseURL } : {})(
        config.model,
      );
    }

    case LlmProvider.enum.google:
      return google(config.model);

    case LlmProvider.enum.ollama: {
      const baseURL = resolveLlmBaseUrl(config);
      if (baseURL === undefined) {
        throw new Error("Ollama requires a configured base URL");
      }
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
