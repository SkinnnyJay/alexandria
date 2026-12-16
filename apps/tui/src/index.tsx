#!/usr/bin/env node
import { render } from "ink";
import { resolve } from "node:path";
import { initLogger } from "@alexandria/observability";
import {
  tryLoadConfig,
  createDefaultConfig,
  loadEnv,
  assertLlmKeysPresent,
} from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { createContainer, isMainModule } from "@alexandria/runtime";
import { createActions } from "./actions.js";
import { App } from "./app.js";

export { App } from "./app.js";

function resolveConfig(): AlexandriaConfig {
  const env = loadEnv();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ??
    createDefaultConfig(env.ALEX_VAULT ?? searchDir);
  const config = env.ALEX_VAULT
    ? { ...base, vault: { ...base.vault, path: resolve(env.ALEX_VAULT) } }
    : base;
  assertLlmKeysPresent(config, env);
  return config;
}

async function main(): Promise<void> {
  // The TUI owns the terminal: anything chattier than warn would corrupt rendering.
  initLogger({ level: "warn", name: "alex-tui" });
  const config = resolveConfig();
  initLogger({ level: config.logLevel });
  const container = await createContainer(config);

  const tui = render(<App {...createActions(container, config)} />);
  try {
    await tui.waitUntilExit();
  } finally {
    tui.cleanup();
    await container.close();
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
