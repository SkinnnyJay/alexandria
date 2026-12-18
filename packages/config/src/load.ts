import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { AlexandriaConfig } from "./schema.js";
import { errorMessage } from "@alexandria/errors";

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
    const msg = errorMessage(e);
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
