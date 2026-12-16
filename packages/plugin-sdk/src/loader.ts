/**
 * Filesystem plugin loader: scan a directory, validate manifests, dynamic-import entries.
 *
 * @packageDocumentation
 */
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { PluginManifest } from "@alexandria/contracts";
import type { Capability } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import { duplicatePluginError } from "./registry.js";
import type { Plugin } from "./registry.js";
import type { PluginRegistry } from "./registry.js";

export type PluginPolicyLevel = "offline" | "local" | "research" | "public";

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

function versionParts(version: string): [number, number, number] {
  const core = version.trim().replace(/^v/, "").split(/[-+]/)[0] ?? "";
  const [major, minor, patch] = core.split(".");
  return [Number(major) || 0, Number(minor) || 0, Number(patch) || 0];
}

/** True when `version` is at least `minimum`. */
export function satisfiesMinVersion(version: string, minimum: string): boolean {
  const a = versionParts(version);
  const b = versionParts(minimum);
  for (let i = 0; i < 3; i++) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}

export interface LoadPluginsResult {
  loaded: string[];
  errors: string[];
}

function isCapabilityAllowed(
  capability: Capability,
  policyLevel: PluginPolicyLevel,
): boolean {
  if (capability === "network") {
    return policyLevel === "research" || policyLevel === "public";
  }
  if (capability === "process:docker") {
    return policyLevel === "research" || policyLevel === "public";
  }
  if (policyLevel === "offline" && capability === "model:invoke") {
    return false;
  }
  return true;
}

function checkManifestCapabilities(
  manifest: PluginManifest,
  policyLevel: PluginPolicyLevel | undefined,
): Result<true> {
  if (policyLevel === undefined) return ok(true);
  for (const cap of manifest.capabilities) {
    if (!isCapabilityAllowed(cap, policyLevel)) {
      return err(
        appError(
          ErrorCode.enum.PLUGIN_CAPABILITY_DENIED,
          `Plugin '${manifest.id}' requires '${cap}' which is denied by policyLevel=${policyLevel}`,
        ),
      );
    }
  }
  return ok(true);
}

interface DiscoveredPlugin {
  dir: string;
  entry: string;
  manifestRaw: unknown;
}

async function readJson(filePath: string): Promise<unknown> {
  const text = await readFile(filePath, "utf-8");
  return JSON.parse(text) as unknown;
}

async function resolveContainedEntry(
  pluginDir: string,
  entry: string,
): Promise<Result<string>> {
  if (entry.includes("\0") || isAbsolute(entry)) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_INVALID_MANIFEST,
        `Plugin entry must be a relative path inside the plugin directory (got ${entry})`,
      ),
    );
  }

  let root: string;
  try {
    root = await realpath(pluginDir);
  } catch {
    root = resolve(pluginDir);
  }

  const candidate = resolve(root, entry);
  let resolvedEntry = candidate;
  try {
    resolvedEntry = await realpath(candidate);
  } catch {}

  const rel = relative(root, resolvedEntry);
  if (
    rel === "" ||
    rel.startsWith(`..${sep}`) ||
    rel === ".." ||
    isAbsolute(rel)
  ) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_INVALID_MANIFEST,
        `Plugin entry escapes plugin directory: ${entry}`,
      ),
    );
  }

  return ok(resolvedEntry);
}

async function discoverPlugins(dir: string): Promise<DiscoveredPlugin[]> {
  const abs = resolve(dir);
  const entries = await readdir(abs, { withFileTypes: true });
  const discovered: DiscoveredPlugin[] = [];
  const claimedDirs = new Set<string>();

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = join(abs, entry.name);
    const manifestPath = join(pluginDir, "alexandria.plugin.json");

    try {
      await stat(manifestPath);
    } catch {
      continue;
    }

    try {
      const raw = await readJson(manifestPath);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        discovered.push({
          dir: pluginDir,
          entry: "./index.js",
          manifestRaw: {
            __invalid: `${manifestPath} must contain a JSON object`,
          },
        });
        claimedDirs.add(pluginDir);
        continue;
      }
      const record = raw as Record<string, unknown>;
      const entryPath =
        typeof record.entry === "string" ? record.entry : "./index.js";
      const manifestRaw: Record<string, unknown> = { ...record };
      delete manifestRaw.entry;
      discovered.push({ dir: pluginDir, entry: entryPath, manifestRaw });
      claimedDirs.add(pluginDir);
    } catch {
      discovered.push({
        dir: pluginDir,
        entry: "./index.js",
        manifestRaw: { __invalid: `Failed to parse ${manifestPath}` },
      });
      claimedDirs.add(pluginDir);
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = join(abs, entry.name);
    if (claimedDirs.has(pluginDir)) continue;

    const pkgPath = join(pluginDir, "package.json");
    try {
      await stat(pkgPath);
    } catch {
      continue;
    }

    try {
      const raw = await readJson(pkgPath);
      if (typeof raw !== "object" || raw === null) continue;
      const pkg = raw as Record<string, unknown>;
      if (pkg.alexandriaPlugin !== true) continue;

      const alexandria = pkg.alexandria;
      if (typeof alexandria !== "object" || alexandria === null) {
        discovered.push({
          dir: pluginDir,
          entry: typeof pkg.main === "string" ? pkg.main : "./index.js",
          manifestRaw: {
            __invalid:
              "package.json has alexandriaPlugin:true but missing alexandria manifest object",
          },
        });
        continue;
      }

      discovered.push({
        dir: pluginDir,
        entry: typeof pkg.main === "string" ? pkg.main : "./index.js",
        manifestRaw: alexandria,
      });
    } catch {
      discovered.push({
        dir: pluginDir,
        entry: "./index.js",
        manifestRaw: { __invalid: `Failed to parse ${pkgPath}` },
      });
    }
  }

  return discovered;
}

function extractPlugin(mod: Record<string, unknown>): Plugin | undefined {
  const def = mod.default;
  if (typeof def === "object" && def !== null && "manifest" in def) {
    return def as Plugin;
  }
  const named = mod.plugin;
  if (typeof named === "object" && named !== null && "manifest" in named) {
    return named as Plugin;
  }
  return undefined;
}

async function loadOne(
  discovered: DiscoveredPlugin,
  registry: PluginRegistry,
  options: LoadPluginsOptions,
): Promise<Result<string>> {
  if (
    typeof discovered.manifestRaw === "object" &&
    discovered.manifestRaw !== null &&
    "__invalid" in discovered.manifestRaw
  ) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_INVALID_MANIFEST,
        String((discovered.manifestRaw as { __invalid: string }).__invalid),
      ),
    );
  }

  const parsed = PluginManifest.safeParse(discovered.manifestRaw);
  if (!parsed.success) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_INVALID_MANIFEST,
        `Invalid manifest in ${discovered.dir}: ${parsed.error.message}`,
      ),
    );
  }

  // Reject duplicates before importing: a rejected plugin must never run code.
  if (registry.has(parsed.data.id)) {
    return err(duplicatePluginError(parsed.data.id));
  }

  if (parsed.data.tier === "worker") {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_INVALID_MANIFEST,
        `Plugin '${parsed.data.id}' declares tier=worker, which is not implemented yet. ` +
          `Use tier=in-process, or see docs/adr/0005-two-tier-plugin-architecture.md.`,
      ),
    );
  }

  const minVersion = parsed.data.minAlexandriaVersion;
  if (
    minVersion !== undefined &&
    options.hostVersion !== undefined &&
    !satisfiesMinVersion(options.hostVersion, minVersion)
  ) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_VERSION_MISMATCH,
        `Plugin '${parsed.data.id}' requires Alexandria >= ${minVersion} ` +
          `(running ${options.hostVersion})`,
      ),
    );
  }

  const capCheck = checkManifestCapabilities(parsed.data, options.policyLevel);
  if (!capCheck.ok) return capCheck;

  const contained = await resolveContainedEntry(
    discovered.dir,
    discovered.entry,
  );
  if (!contained.ok) return contained;
  const entryAbs = contained.value;

  let mod: Record<string, unknown>;
  try {
    mod = (await import(pathToFileURL(entryAbs).href)) as Record<
      string,
      unknown
    >;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(
      appError(
        ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
        `Failed to import ${entryAbs}: ${msg}`,
      ),
    );
  }

  const rawPlugin = extractPlugin(mod);
  if (rawPlugin === undefined) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
        `Plugin module ${entryAbs} must export { default: Plugin } or { plugin: Plugin }`,
      ),
    );
  }

  const getSourceAdapter = rawPlugin.getSourceAdapter;
  const getWorkflows = rawPlugin.getWorkflows;
  const plugin: Plugin = {
    manifest: parsed.data,
    ...(rawPlugin.onLoad !== undefined
      ? { onLoad: rawPlugin.onLoad.bind(rawPlugin) }
      : {}),
    ...(rawPlugin.onUnload !== undefined
      ? { onUnload: rawPlugin.onUnload.bind(rawPlugin) }
      : {}),
    ...(typeof getSourceAdapter === "function"
      ? {
          getSourceAdapter: getSourceAdapter.bind(rawPlugin),
        }
      : {}),
    ...(typeof getWorkflows === "function"
      ? {
          getWorkflows: getWorkflows.bind(rawPlugin),
        }
      : {}),
  };

  if (plugin.onLoad !== undefined) {
    const loadResult = await plugin.onLoad({
      config: options.pluginConfig?.[parsed.data.id] ?? {},
      loggerName: `plugin:${parsed.data.id}`,
    });
    if (!loadResult.ok) {
      return err(
        appError(
          ErrorCode.enum.PLUGIN_EXECUTION_FAILED,
          `onLoad failed for ${parsed.data.id}: ${loadResult.error.message}`,
        ),
      );
    }
  }

  const registered = registry.register(plugin);
  if (!registered.ok) return registered;
  return ok(parsed.data.id);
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
