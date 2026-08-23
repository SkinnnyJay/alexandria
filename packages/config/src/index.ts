/**
 * Configuration loader: reads YAML from vault / .alexandria / cwd.
 *
 * @packageDocumentation
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import {
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
  DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  DEFAULT_LOCK_TIMEOUT_SEC,
  DEFAULT_OLLAMA_BASE_URL,
} from "@alexandria/domain";

// ── Config schema ─────────────────────────────────────────────────────────────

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

export const LlmProviderConfig = z
  .object({
    provider: z.enum(["anthropic", "openai", "google", "ollama"]),
    model: z.string().min(1),
    /**
     * USD spend cap enforced at the LLM boundary, cumulative for the lifetime
     * of one container — a per-invocation cap for the CLI, a per-process cap
     * for the API/MCP/WS servers. Not per request and not per workflow run;
     * `WorkflowRun.budgetUsd` is a separate per-run ledger (ADR-0011).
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
  if (config.provider === "ollama") return DEFAULT_OLLAMA_BASE_URL;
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
  embeddingProvider: EmbeddingProvider.default("hash"),
  /** Model id for OpenAI provider (ignored for hash). */
  embeddingModel: z.string().default("text-embedding-3-small"),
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
    embeddingProvider: "hash",
    embeddingModel: "text-embedding-3-small",
    embeddingDimensions: DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  }),
  /** Approval policy — maps 1:1 to @alexandria/policy ApprovalPolicy */
  approvalMode: ApprovalMode.default("human"),
  /** Operating policy level gating network / LLM / Docker */
  policyLevel: PolicyLevel.default("local"),
  /** Allowlisted Docker images for research (empty = deny all). */
  dockerAllowedImages: z.array(z.string()).default([]),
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

// ── Defaults / Env ────────────────────────────────────────────────────────────

/** Shared default model — aligns with alexandria.example.yaml. */
export const DEFAULT_LLM_MODEL = "claude-sonnet-4-5";

/**
 * Create a complete AlexandriaConfig for a vault path (CLI/TUI fallback,
 * vault:init). Prefer tryLoadConfig when a YAML file exists.
 */
export function createDefaultConfig(vaultPath: string): AlexandriaConfig {
  return AlexandriaConfig.parse({
    vault: { path: resolve(vaultPath) },
    llm: {
      provider: "anthropic",
      model: DEFAULT_LLM_MODEL,
      budgetUsd: 0,
      enabled: false,
    },
  });
}

export const EnvSchema = z.object({
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1).optional(),
  ALEX_VAULT: z.string().min(1).optional(),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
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
    config.search.embeddingProvider === "openai" &&
    !env.OPENAI_API_KEY
  ) {
    throw new Error(
      `search.embeddingProvider="openai" requires OPENAI_API_KEY ` +
        `(set the env var; secrets must not be in YAML)`,
    );
  }

  if (!config.llm.enabled) return;
  const provider = config.llm.provider;
  const ok =
    (provider === "anthropic" && !!env.ANTHROPIC_API_KEY) ||
    (provider === "openai" && !!env.OPENAI_API_KEY) ||
    (provider === "google" && !!env.GOOGLE_GENERATIVE_AI_API_KEY) ||
    provider === "ollama";
  if (!ok) {
    throw new Error(
      `llm.enabled requires an API key for provider=${provider} ` +
        `(set the corresponding env var; secrets must not be in YAML)`,
    );
  }
}

// ── Loader ────────────────────────────────────────────────────────────────────

const CONFIG_FILENAMES = [
  ".alexandria/config.yaml",
  ".alexandria/config.yml",
  "alexandria.yaml",
  "alexandria.yml",
];

function parseConfigFile(filePath: string): AlexandriaConfig {
  const raw = readFileSync(filePath, "utf-8");
  let parsed: unknown;
  try {
    parsed = parseYaml(raw);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(`Invalid YAML in ${filePath}: ${msg}`);
  }
  const cfg = AlexandriaConfig.parse(parsed);
  const configDir = dirname(filePath);
  return {
    ...cfg,
    vault: {
      ...cfg.vault,
      path: resolve(configDir, cfg.vault.path),
    },
    ...(cfg.pluginsDir !== undefined
      ? { pluginsDir: resolve(configDir, cfg.pluginsDir) }
      : {}),
  };
}

/** First config file present in `dir`, in precedence order, or undefined. */
function findConfigFile(dir: string): string | undefined {
  for (const filename of CONFIG_FILENAMES) {
    const filePath = resolve(dir, filename);
    if (existsSync(filePath)) return filePath;
  }
  return undefined;
}

/**
 * Load config from `searchDir`, or `undefined` when there is none.
 *
 * Missing and malformed are deliberately different outcomes: a missing config
 * is a normal state the CLI and TUI recover from with `createDefaultConfig`,
 * while a malformed one is a mistake the user needs to see, so it throws.
 */
export function tryLoadConfig(
  searchDir?: string,
): AlexandriaConfig | undefined {
  const filePath = findConfigFile(resolve(searchDir ?? process.cwd()));
  return filePath === undefined ? undefined : parseConfigFile(filePath);
}

/**
 * Resolve config for agent-facing transports (MCP/API/WS): missing or invalid
 * is fatal. Does not fall back to cwd-as-vault.
 */
export function requireConfig(searchDir?: string): AlexandriaConfig {
  const dir = resolve(searchDir ?? process.cwd());
  const config = tryLoadConfig(dir);
  if (config === undefined) {
    throw new Error(
      `No Alexandria config found in ${dir}. Agent transports require an ` +
        `explicit Alexandria config (alexandria.yaml or .alexandria/config.yaml).`,
    );
  }
  return config;
}

/** Whether LLM compilation is allowed under this config. */
export function isLlmEnabled(config: AlexandriaConfig): boolean {
  if (config.policyLevel === "offline") return false;
  if (!config.llm.enabled) return false;
  if (config.llm.budgetUsd <= 0) return false;
  return true;
}

/** Whether network acquisition is allowed. */
export function isNetworkAllowed(config: AlexandriaConfig): boolean {
  return config.policyLevel === "research" || config.policyLevel === "public";
}

/** Whether Docker research runs are allowed. */
export function isDockerAllowed(config: AlexandriaConfig): boolean {
  return config.policyLevel === "research" || config.policyLevel === "public";
}
