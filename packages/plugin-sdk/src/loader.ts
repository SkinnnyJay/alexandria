/**
 * Filesystem plugin loader: scan a directory, validate manifests, dynamic-import entries.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { PluginPolicyLevel } from "./loading/capabilities.js";
import { checkManifestCapabilities } from "./loading/capabilities.js";
import type { DiscoveredPlugin } from "./loading/discover.js";
import { discoverPlugins } from "./loading/discover.js";
import { resolveContainedEntry } from "./loading/entry-path.js";
import { importPlugin } from "./loading/import-plugin.js";
import { validateManifest } from "./loading/validate.js";
import type { Plugin, PluginRegistry } from "./registry.js";

export type { PluginPolicyLevel } from "./loading/capabilities.js";
export { satisfiesMinVersion } from "./loading/version.js";

export interface LoadPluginsOptions {
  /** When set, refuse plugins that declare network/docker caps denied by policy. */
  policyLevel?: PluginPolicyLevel;
  /**
   * Alexandria's own version, compared against each plugin's
   * `minAlexandriaVersion`. Omit to skip the check.
   */
  hostVersion?: string;
  /** Per-plugin config from `alexandria.yaml`, keyed by plugin id. */
  pluginConfig?: Record<string, Record<string, unknown>>;
}

export interface LoadPluginsResult {
  loaded: string[];
  errors: string[];
}

async function activate(
  plugin: Plugin,
  options: LoadPluginsOptions,
): Promise<Result<void>> {
  if (plugin.onLoad === undefined) return ok(undefined);
  const { id } = plugin.manifest;
  const failed = (reason: string) =>
    err(
      appError(
        ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
        `onLoad failed for ${id}: ${reason}`,
      ),
    );
  try {
    const loaded = await plugin.onLoad({
      config: options.pluginConfig?.[id] ?? {},
      loggerName: `plugin:${id}`,
    });
    if (loaded?.ok === true) return loaded;
    return failed(loaded?.error?.message ?? "onLoad did not return a Result");
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }
}

async function loadOne(
  discovered: DiscoveredPlugin,
  registry: PluginRegistry,
  options: LoadPluginsOptions,
): Promise<Result<string>> {
  const manifest = validateManifest(discovered, registry, options.hostVersion);
  if (!manifest.ok) return manifest;

  const allowed = checkManifestCapabilities(
    manifest.value,
    options.policyLevel,
  );
  if (!allowed.ok) return allowed;

  const entry = await resolveContainedEntry(discovered.dir, discovered.entry);
  if (!entry.ok) return entry;

  const plugin = await importPlugin(entry.value, manifest.value);
  if (!plugin.ok) return plugin;

  const activated = await activate(plugin.value, options);
  if (!activated.ok) return activated;

  const registered = registry.register(plugin.value);
  if (!registered.ok) return registered;
  return ok(manifest.value.id);
}

/**
 * Scan `dir` for plugin packages, validate manifests, import entries, register survivors.
 * Per-plugin failures are collected; other plugins still load.
 */
export async function loadPluginsFromDir(
  dir: string,
  registry: PluginRegistry,
  options: LoadPluginsOptions = {},
): Promise<Result<LoadPluginsResult>> {
  let discovered: DiscoveredPlugin[];
  try {
    discovered = await discoverPlugins(dir);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(
      appError(
        ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
        `Failed to scan pluginsDir ${dir}: ${msg}`,
      ),
    );
  }

  const loaded: string[] = [];
  const errors: string[] = [];
  for (const item of discovered) {
    const result = await loadOne(item, registry, options);
    if (result.ok) {
      loaded.push(result.value);
    } else {
      errors.push(result.error.message);
    }
  }
  return ok({ loaded, errors });
}
