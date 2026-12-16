import { pathToFileURL } from "node:url";
import type { PluginManifest } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { Plugin } from "../registry.js";

function executionFailed(message: string): Result<never> {
  return err(appError(ErrorCode.enum.PLUGIN_EXECUTION_FAILED, message));
}

function extractPlugin(mod: Record<string, unknown>): Plugin | undefined {
  for (const candidate of [mod.default, mod.plugin]) {
    if (
      typeof candidate === "object" &&
      candidate !== null &&
      "manifest" in candidate
    ) {
      return candidate as Plugin;
    }
  }
  return undefined;
}

/** The validated manifest replaces whatever the module declared. */
function withManifest(raw: Plugin, manifest: PluginManifest): Plugin {
  const { getSourceAdapter, getWorkflows } = raw;
  return {
    manifest,
    ...(raw.onLoad !== undefined ? { onLoad: raw.onLoad.bind(raw) } : {}),
    ...(raw.onUnload !== undefined ? { onUnload: raw.onUnload.bind(raw) } : {}),
    ...(typeof getSourceAdapter === "function"
      ? { getSourceAdapter: getSourceAdapter.bind(raw) }
      : {}),
    ...(typeof getWorkflows === "function"
      ? { getWorkflows: getWorkflows.bind(raw) }
      : {}),
  };
}

export async function importPlugin(
  entryPath: string,
  manifest: PluginManifest,
): Promise<Result<Plugin>> {
  let mod: Record<string, unknown>;
  try {
    mod = (await import(pathToFileURL(entryPath).href)) as Record<
      string,
      unknown
    >;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return executionFailed(`Failed to import ${entryPath}: ${msg}`);
  }

  const raw = extractPlugin(mod);
  if (raw === undefined) {
    return executionFailed(
      `Plugin module ${entryPath} must export { default: Plugin } or { plugin: Plugin }`,
    );
  }
  return ok(withManifest(raw, manifest));
}
