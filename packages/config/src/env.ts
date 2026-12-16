import { z } from "zod";
import type { AlexandriaConfig } from "./schema.js";
import { EmbeddingProvider, LlmProvider } from "./schema.js";

const MAX_PORT = 65_535;
const DEFAULT_PORT = 8_787;
const PROVIDER = LlmProvider.enum;

export const EnvSchema = z.object({
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1).optional(),
  ALEX_VAULT: z.string().min(1).optional(),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(MAX_PORT).default(DEFAULT_PORT),
  ALEX_ALLOW_REMOTE: z
    .enum(["0", "1", "true", "false"])
    .optional()
    .transform((v) => v === "1" || v === "true"),
  ALEX_API_TOKEN: z.string().min(1).optional(),
});
export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(env: NodeJS.ProcessEnv = process.env): Env {
  return EnvSchema.parse(env);
}

function hasProviderKey(provider: LlmProvider, env: Env): boolean {
  switch (provider) {
    case PROVIDER.anthropic:
      return !!env.ANTHROPIC_API_KEY;
    case PROVIDER.openai:
      return !!env.OPENAI_API_KEY;
    case PROVIDER.google:
      return !!env.GOOGLE_GENERATIVE_AI_API_KEY;
    case PROVIDER.ollama:
      return true;
  }
}

/**
 * Fail closed when a configured provider needs an API key that is missing.
 *
 * Covers two independent providers:
 * - `llm.provider`, checked only when `llm.enabled` (Ollama is exempt — local).
 * - `search.embeddingProvider`, checked whenever `search.enableVector` is on.
 *   Embeddings are independent of `llm.enabled`, so an offline-LLM config that
 *   still embeds through OpenAI is caught here rather than at first embed call.
 */
export function assertLlmKeysPresent(
  config: AlexandriaConfig,
  env: Env = loadEnv(),
): void {
  if (
    config.search.enableVector &&
    config.search.embeddingProvider === EmbeddingProvider.enum.openai &&
    !env.OPENAI_API_KEY
  ) {
    throw new Error(
      `search.embeddingProvider="openai" requires OPENAI_API_KEY ` +
        `(set the env var; secrets must not be in YAML)`,
    );
  }

  if (!config.llm.enabled) return;
  const provider = config.llm.provider;
  if (!hasProviderKey(provider, env)) {
    throw new Error(
      `llm.enabled requires an API key for provider=${provider} ` +
        `(set the corresponding env var; secrets must not be in YAML)`,
    );
  }
}
