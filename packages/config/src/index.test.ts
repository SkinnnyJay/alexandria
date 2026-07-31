/**
 * Config schema smoke tests.
 */
import { describe, it, expect } from "vitest";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  AlexandriaConfig,
  resolveLlmBaseUrl,
  createDefaultConfig,
  loadEnv,
  assertLlmKeysPresent,
  tryLoadConfig,
  DEFAULT_LLM_MODEL,
} from "./index.js";
import { DEFAULT_OLLAMA_BASE_URL } from "@alexandria/domain";

describe("AlexandriaConfig", () => {
  it("parses minimal vault + llm config", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/vault" },
      llm: { provider: "ollama", model: "llama3.2" },
    });
    expect(cfg.policyLevel).toBe("local");
    expect(cfg.llm.enabled).toBe(false);
    expect(cfg.search.enableVector).toBe(false);
    expect(cfg.search.embeddingProvider).toBe("hash");
  });

  it("resolveLlmBaseUrl defaults for ollama", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/vault" },
      llm: { provider: "ollama", model: "llama3.2" },
    });
    expect(resolveLlmBaseUrl(cfg.llm)).toBe(DEFAULT_OLLAMA_BASE_URL);
  });

  it("resolveLlmBaseUrl respects explicit baseUrl", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/vault" },
      llm: {
        provider: "ollama",
        model: "llama3.2",
        baseUrl: "http://127.0.0.1:11434/v1",
      },
    });
    expect(resolveLlmBaseUrl(cfg.llm)).toBe("http://127.0.0.1:11434/v1");
  });

  it("pluginsDir defaults to undefined", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/vault" },
      llm: { provider: "ollama", model: "llama3.2" },
    });
    expect(cfg.pluginsDir).toBeUndefined();
  });

  it("requires fallbackCostPerMillionUsd when budgetUsd > 0", () => {
    expect(() =>
      AlexandriaConfig.parse({
        vault: { path: "/tmp/vault" },
        llm: { provider: "anthropic", model: "claude-sonnet-4-5", budgetUsd: 1 },
      }),
    ).toThrow(/fallbackCostPerMillionUsd/);
  });

  it("accepts budget with fallback cost", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/vault" },
      llm: {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        budgetUsd: 1,
        fallbackCostPerMillionUsd: 5,
      },
    });
    expect(cfg.llm.fallbackCostPerMillionUsd).toBe(5);
  });
});

describe("createDefaultConfig", () => {
  it("returns complete config with resolved vault path", () => {
    const cfg = createDefaultConfig("/tmp/my-vault");
    expect(cfg.vault.path).toBe("/tmp/my-vault");
    expect(cfg.llm.model).toBe(DEFAULT_LLM_MODEL);
    expect(cfg.llm.enabled).toBe(false);
    expect(cfg.schemaVersion).toBe(1);
  });
});

describe("EnvSchema / loadEnv", () => {
  it("defaults HOST and PORT", () => {
    const env = loadEnv({});
    expect(env.HOST).toBe("127.0.0.1");
    expect(env.PORT).toBe(8787);
  });

  it("parses PORT as number", () => {
    const env = loadEnv({ PORT: "9000" });
    expect(env.PORT).toBe(9000);
  });
});

describe("assertLlmKeysPresent", () => {
  it("no-ops when llm disabled", () => {
    const cfg = createDefaultConfig("/tmp/v");
    expect(() =>
      assertLlmKeysPresent(cfg, loadEnv({})),
    ).not.toThrow();
  });

  it("throws when anthropic enabled without key", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/v" },
      llm: {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        enabled: true,
        budgetUsd: 1,
        fallbackCostPerMillionUsd: 5,
      },
    });
    expect(() => assertLlmKeysPresent(cfg, loadEnv({}))).toThrow(/API key/);
  });

  it("allows ollama without key", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/v" },
      llm: {
        provider: "ollama",
        model: "llama3.2",
        enabled: true,
        budgetUsd: 1,
        fallbackCostPerMillionUsd: 0.1,
      },
    });
    expect(() => assertLlmKeysPresent(cfg, loadEnv({}))).not.toThrow();
  });
});

describe("relative path resolution", () => {
  it("resolves vault.path and pluginsDir relative to config file", () => {
    const dir = mkdtempSync(join(tmpdir(), "alex-cfg-"));
    mkdirSync(join(dir, ".alexandria"), { recursive: true });
    writeFileSync(
      join(dir, ".alexandria", "config.yaml"),
      `
schemaVersion: 1
vault:
  path: ./vault
llm:
  provider: ollama
  model: llama3.2
pluginsDir: ./plugins
`,
    );
    const cfg = tryLoadConfig(dir);
    expect(cfg).toBeDefined();
    // Paths resolve relative to the config file directory (.alexandria/)
    expect(cfg!.vault.path).toBe(join(dir, ".alexandria", "vault"));
    expect(cfg!.pluginsDir).toBe(join(dir, ".alexandria", "plugins"));
  });
});
