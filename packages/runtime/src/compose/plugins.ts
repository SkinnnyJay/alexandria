import { existsSync } from "node:fs";
import type { AlexandriaConfig } from "@alexandria/config";
import type { AdapterRegistry } from "@alexandria/intake";
import type { PluginRegistry } from "@alexandria/plugin-sdk";
import { loadPluginsFromDir } from "@alexandria/plugin-sdk";
import { ALEXANDRIA_VERSION } from "../version.js";
import { logger } from "./logger.js";

function registerAdapters(
  plugins: PluginRegistry,
  adapters: AdapterRegistry,
): void {
  for (const adapter of plugins.collectSourceAdapters()) {
    adapters.registerAdapter(adapter);
    logger.info({ kind: adapter.kind }, "Registered plugin source adapter");
  }
}

/** Returns the reason bootstrap must fail, if `pluginsStrict` demands it. */
export async function loadPlugins(
  config: AlexandriaConfig,
  plugins: PluginRegistry,
  adapters: AdapterRegistry,
): Promise<string | undefined> {
  if (config.pluginsDir === undefined || !existsSync(config.pluginsDir)) {
    return undefined;
  }
  const loaded = await loadPluginsFromDir(config.pluginsDir, plugins, {
    policyLevel: config.policyLevel,
    hostVersion: ALEXANDRIA_VERSION,
    pluginConfig: config.pluginConfig,
  });
  if (!loaded.ok) {
    logger.warn({ error: loaded.error }, "Plugin directory load failed");
    return config.pluginsStrict
      ? `pluginsStrict: plugin directory load failed: ${loaded.error.message}`
      : undefined;
  }
  const { errors } = loaded.value;
  if (errors.length > 0) {
    logger.warn({ errors }, "Some plugins failed to load");
    if (config.pluginsStrict) {
      return `pluginsStrict: ${errors.length} plugin(s) failed: ${errors.join("; ")}`;
    }
  }
  if (loaded.value.loaded.length > 0) {
    logger.info({ plugins: loaded.value.loaded }, "Plugins loaded");
  }
  registerAdapters(plugins, adapters);
  return undefined;
}
