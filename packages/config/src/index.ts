/**
 * Configuration loader: reads YAML from vault / .alexandria / cwd.
 *
 * @packageDocumentation
 */
export type { Env } from "./env.js";
export { assertLlmKeysPresent, EnvSchema, loadEnv } from "./env.js";
export { requireConfig, tryLoadConfig } from "./load.js";
export { isDockerAllowed, isLlmEnabled, isNetworkAllowed } from "./policy.js";
export {
  AlexandriaConfig,
  ApprovalMode,
  createDefaultConfig,
  DEFAULT_LLM_MODEL,
  EmbeddingProvider,
  LlmProvider,
  LlmProviderConfig,
  PolicyLevel,
  resolveLlmBaseUrl,
  SearchConfig,
  VaultConfig,
} from "./schema.js";
