import {
  DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  DEFAULT_LOCK_TIMEOUT_SEC,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
} from "@alexandria/domain";
import { resolve } from "node:path";
import { z } from "zod";

export const PolicyLevel = z.enum(["offline", "local", "research", "public"]);
export type PolicyLevel = z.infer<typeof PolicyLevel>;

export const ApprovalMode = z.enum([
  "human",
  "auto-approve-librarian",
  "auto-approve-all",
]);
export type ApprovalMode = z.infer<typeof ApprovalMode>;

export const EmbeddingProvider = z.enum(["hash", "openai"]);
export type EmbeddingProvider = z.infer<typeof EmbeddingProvider>;

export const LlmProvider = z.enum(["anthropic", "openai", "google", "ollama"]);
export type LlmProvider = z.infer<typeof LlmProvider>;

const PROVIDER = LlmProvider.enum;
const DEFAULT_EMBEDDING_PROVIDER = EmbeddingProvider.enum.hash;
const DEFAULT_DOCKER_PIDS_LIMIT = 256;
const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";

export const LlmProviderConfig = z
  .object({
    provider: LlmProvider,
    model: z.string().min(1),
    /**
     * USD spend cap enforced at the LLM boundary, cumulative for the lifetime
     * of one container — a per-invocation cap for the CLI, a per-process cap
     * for the API/MCP/WS servers. Not per request and not per workflow run;
     * `WorkflowRun.budgetUsd` is a separate per-run ledger (ADR-011).
     * 0 = disabled unless explicitly enabled.
     *
     * Covers completions, and embeddings too once
     * `search.embeddingCostPerMillionTokens` is set — without a price the
     * meter cannot convert tokens to dollars, so embedding spend is counted
     * in tokens but not charged here. `hash` embeddings are local and free.
     */
    budgetUsd: z.number().nonnegative().default(0),
    /** Explicit enable; when false, OfflineCompiler is used regardless of API keys */
    enabled: z.boolean().default(false),
    /**
     * Optional OpenAI-compatible base URL.
     * Defaults to local Ollama when provider is `ollama`.
     */
    baseUrl: z.string().url().optional(),
    /**
     * Cost per million tokens (input≈output blended) for unknown models.
     * Required when budgetUsd > 0 so BudgetGuard never charges $0 for unknowns.
     */
    fallbackCostPerMillionUsd: z.number().positive().optional(),
  })
  .superRefine((llm, ctx) => {
    if (llm.budgetUsd > 0 && llm.fallbackCostPerMillionUsd === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["fallbackCostPerMillionUsd"],
        message:
          "llm.fallbackCostPerMillionUsd is required when llm.budgetUsd > 0",
      });
    }
  });
export type LlmProviderConfig = z.infer<typeof LlmProviderConfig>;

/** Resolved base URL for OpenAI-compatible providers. */
export function resolveLlmBaseUrl(
  config: LlmProviderConfig,
): string | undefined {
  if (config.baseUrl !== undefined) return config.baseUrl;
  if (config.provider === PROVIDER.ollama) return DEFAULT_OLLAMA_BASE_URL;
  return undefined;
}

export const VaultConfig = z.object({
  /** Absolute path to the vault directory */
  path: z.string().min(1),
  /** Git author name for automated commits */
  authorName: z.string().default("Alexandria"),
  /** Git author email for automated commits */
  authorEmail: z.string().default("alexandria@localhost"),
  /** Git branch to operate on */
  branch: z.string().default("main"),
  /** Max seconds to hold vault write lock */
  lockTimeoutSec: z.number().int().positive().default(DEFAULT_LOCK_TIMEOUT_SEC),
});
export type VaultConfig = z.infer<typeof VaultConfig>;

export const SearchConfig = z.object({
  defaultTopK: z.number().int().positive().default(DEFAULT_SEARCH_TOP_K),
  defaultVectorWeight: z.number().min(0).max(1).default(DEFAULT_VECTOR_WEIGHT),
  enableVector: z.boolean().default(false),
  /**
   * Provider for embeddings when enableVector is true.
   *
   * `openai` bills per token and is **not** covered by `llm.budgetUsd` — see
   * that field. `hash` is deterministic, local, and free.
   */
  embeddingProvider: EmbeddingProvider.default(DEFAULT_EMBEDDING_PROVIDER),
  /** Model id for OpenAI provider (ignored for hash). */
  embeddingModel: z.string().default(DEFAULT_EMBEDDING_MODEL),
  /**
   * Price per million embedding tokens, for cost accounting and for charging
   * embeddings against `llm.budgetUsd`.
   *
   * No default on purpose: guessing a provider's price would put a
   * confidently wrong number in your audit trail. Leave it unset and tokens
   * are still counted and reported — only the USD figure and the cap are
   * skipped. Set it from your provider's current pricing to include
   * embeddings in the budget.
   */
  embeddingCostPerMillionTokens: z.number().positive().optional(),
  /** Embedding dimensions (hash default 384; openai text-embedding-3-small often 1536). */
  embeddingDimensions: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_HASH_EMBEDDING_DIMENSIONS),
});
export type SearchConfig = z.infer<typeof SearchConfig>;

export const AlexandriaConfig = z.object({
  schemaVersion: z.literal(1).default(1),
  vault: VaultConfig,
  llm: LlmProviderConfig,
  search: SearchConfig.default({
    defaultTopK: DEFAULT_SEARCH_TOP_K,
    defaultVectorWeight: DEFAULT_VECTOR_WEIGHT,
    enableVector: false,
    embeddingProvider: DEFAULT_EMBEDDING_PROVIDER,
    embeddingModel: DEFAULT_EMBEDDING_MODEL,
    embeddingDimensions: DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  }),
  /** Approval policy — maps 1:1 to @alexandria/policy ApprovalPolicy */
  approvalMode: ApprovalMode.default("human"),
  /** Operating policy level gating network / LLM / Docker */
  policyLevel: PolicyLevel.default(PolicyLevel.enum.local),
  /** Allowlisted Docker images for research (empty = deny all). */
  dockerAllowedImages: z.array(z.string()).default([]),
  /** `docker run --memory` for research containers (e.g. "512m", "2g"). */
  dockerMemory: z
    .string()
    .regex(/^[1-9]\d*[bkmg]?$/i, "e.g. 512m or 2g")
    .default("512m"),
  /** `docker run --pids-limit` for research containers. */
  dockerPidsLimit: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_DOCKER_PIDS_LIMIT),
  /**
   * Optional hostname allowlist for URL intake (suffixes). Empty = deny-list only.
   */
  fetchAllowedHostSuffixes: z.array(z.string().min(1)).default([]),
  /**
   * Optional directory of Alexandria plugins (each subdir with
   * alexandria.plugin.json or package.json alexandriaPlugin: true).
   * Paths are resolved relative to the config file directory.
   * Undefined = skip loading.
   */
  pluginsDir: z.string().min(1).optional(),
  /**
   * When true, fail container bootstrap if any plugin fails to load.
   * Default: warn and continue.
   */
  pluginsStrict: z.boolean().default(false),
  /**
   * Per-plugin config, keyed by plugin id, handed to each plugin's `onLoad`.
   * Alexandria does not interpret the values — a plugin declaring
   * `configSchema` validates its own entry.
   */
  pluginConfig: z
    .record(z.string(), z.record(z.string(), z.unknown()))
    .default({}),
  /** Log level */
  logLevel: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
});
export type AlexandriaConfig = z.infer<typeof AlexandriaConfig>;

/** Shared default model — aligns with examples/config/alexandria.example.yaml. */
export const DEFAULT_LLM_MODEL = "claude-sonnet-4-5";

/**
 * Create a complete AlexandriaConfig for a vault path (CLI/TUI fallback,
 * vault:init). Prefer tryLoadConfig when a YAML file exists.
 */
export function createDefaultConfig(vaultPath: string): AlexandriaConfig {
  return AlexandriaConfig.parse({
    vault: { path: resolve(vaultPath) },
    llm: {
      provider: PROVIDER.anthropic,
      model: DEFAULT_LLM_MODEL,
      budgetUsd: 0,
      enabled: false,
    },
  });
}
