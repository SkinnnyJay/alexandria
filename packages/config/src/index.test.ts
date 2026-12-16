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
  requireConfig,
  DEFAULT_LLM_MODEL,
  isDockerAllowed,
  isLlmEnabled,
  isNetworkAllowed,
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
        llm: {
          provider: "anthropic",
          model: "claude-sonnet-4-5",
          budgetUsd: 1,
        },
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
    expect(() => assertLlmKeysPresent(cfg, loadEnv({}))).not.toThrow();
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

  it("throws when the openai embedding provider has no key, even with llm disabled", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/v" },
      llm: { provider: "anthropic", model: "claude-sonnet-4-5" },
      search: { enableVector: true, embeddingProvider: "openai" },
    });
    expect(cfg.llm.enabled).toBe(false);
    expect(() => assertLlmKeysPresent(cfg, loadEnv({}))).toThrow(
      /OPENAI_API_KEY/,
    );
  });

  it("allows the openai embedding provider when the key is present", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/v" },
      llm: { provider: "anthropic", model: "claude-sonnet-4-5" },
      search: { enableVector: true, embeddingProvider: "openai" },
    });
    expect(() =>
      assertLlmKeysPresent(cfg, loadEnv({ OPENAI_API_KEY: "sk-test" })),
    ).not.toThrow();
  });

  it("does not require an embedding key when vector search is off", () => {
    const cfg = AlexandriaConfig.parse({
      vault: { path: "/tmp/v" },
      llm: { provider: "anthropic", model: "claude-sonnet-4-5" },
      search: { enableVector: false, embeddingProvider: "openai" },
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
    if (cfg === undefined) return;
    expect(cfg.vault.path).toBe(join(dir, ".alexandria", "vault"));
    expect(cfg.pluginsDir).toBe(join(dir, ".alexandria", "plugins"));
  });
});

describe("config loader precedence and failure modes", () => {
  function withConfig(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), "alexandria-cfg-"));
    for (const [name, body] of Object.entries(files)) {
      const full = join(dir, name);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, body, "utf-8");
    }
    return dir;
  }

  const MINIMAL = `vault:\n  path: ./v\nllm:\n  provider: anthropic\n  model: m\n`;

  it("returns undefined when no config file exists", () => {
    expect(
      tryLoadConfig(mkdtempSync(join(tmpdir(), "alexandria-empty-"))),
    ).toBeUndefined();
  });

  it("throws on malformed YAML rather than reporting it missing", () => {
    const dir = withConfig({ "alexandria.yaml": "vault: [unclosed\n" });
    expect(() => tryLoadConfig(dir)).toThrow(/Invalid YAML/);
  });

  it("throws when the file parses but violates the schema", () => {
    const dir = withConfig({ "alexandria.yaml": "vault: {}\n" });
    expect(() => tryLoadConfig(dir)).toThrow();
  });

  it("prefers .alexandria/config.yaml over a sibling alexandria.yaml", () => {
    const dir = withConfig({
      ".alexandria/config.yaml": MINIMAL.replace("./v", "./from-dot-dir"),
      "alexandria.yaml": MINIMAL.replace("./v", "./from-root"),
    });
    const cfg = tryLoadConfig(dir);
    expect(cfg?.vault.path).toBe(join(dir, ".alexandria", "from-dot-dir"));
  });

  it("requireConfig throws with the transport hint when nothing is found", () => {
    const dir = mkdtempSync(join(tmpdir(), "alexandria-none-"));
    expect(() => requireConfig(dir)).toThrow(/Agent transports require/);
  });

  it("requireConfig surfaces the parse error, not the missing-config hint", () => {
    const dir = withConfig({ "alexandria.yaml": "vault: [unclosed\n" });
    expect(() => requireConfig(dir)).toThrow(/Invalid YAML/);
  });
});

describe("policy gates", () => {
  const at = (policyLevel: AlexandriaConfig["policyLevel"]) => ({
    ...createDefaultConfig("/tmp/vault"),
    policyLevel,
  });

  it("opens the network and Docker only for online levels", () => {
    for (const level of ["offline", "local"] as const) {
      expect(isNetworkAllowed(at(level))).toBe(false);
      expect(isDockerAllowed(at(level))).toBe(false);
    }
    for (const level of ["research", "public"] as const) {
      expect(isNetworkAllowed(at(level))).toBe(true);
      expect(isDockerAllowed(at(level))).toBe(true);
    }
  });

  it("needs an online-capable level, the switch and a budget for the LLM", () => {
    const base = at("local");
    const on = { ...base, llm: { ...base.llm, enabled: true, budgetUsd: 1 } };
    expect(isLlmEnabled(on)).toBe(true);
    expect(isLlmEnabled({ ...on, policyLevel: "offline" })).toBe(false);
    expect(isLlmEnabled({ ...on, llm: { ...on.llm, enabled: false } })).toBe(
      false,
    );
    expect(isLlmEnabled({ ...on, llm: { ...on.llm, budgetUsd: 0 } })).toBe(
      false,
    );
  });
});
