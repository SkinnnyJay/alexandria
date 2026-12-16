import { PluginManifest, PluginTier } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { PluginRegistry } from "../registry.js";
import { duplicatePluginError } from "../registry.js";
import type { DiscoveredPlugin } from "./discover.js";
import { satisfiesMinVersion } from "./version.js";

function invalid(message: string): Result<never> {
  return err(appError(ErrorCode.enum.PLUGIN_INVALID_MANIFEST, message));
}

function parseManifest(discovered: DiscoveredPlugin): Result<PluginManifest> {
  const { manifestRaw } = discovered;
  if (
    typeof manifestRaw === "object" &&
    manifestRaw !== null &&
    "__invalid" in manifestRaw
  ) {
    return invalid(String((manifestRaw as { __invalid: string }).__invalid));
  }
  const parsed = PluginManifest.safeParse(manifestRaw);
  if (!parsed.success) {
    return invalid(
      `Invalid manifest in ${discovered.dir}: ${parsed.error.message}`,
    );
  }
  return ok(parsed.data);
}

/** Everything that can be decided before any plugin code runs. */
export function validateManifest(
  discovered: DiscoveredPlugin,
  registry: PluginRegistry,
  hostVersion: string | undefined,
): Result<PluginManifest> {
  const parsed = parseManifest(discovered);
  if (!parsed.ok) return parsed;
  const manifest = parsed.value;

  // Reject duplicates before importing: a rejected plugin must never run code.
  if (registry.has(manifest.id)) {
    return err(duplicatePluginError(manifest.id));
  }
  if (manifest.tier === PluginTier.enum.worker) {
    return invalid(
      `Plugin '${manifest.id}' declares tier=worker, which is not implemented yet. ` +
        `Use tier=in-process, or see docs/adr/0005-two-tier-plugin-architecture.md.`,
    );
  }
  const minVersion = manifest.minAlexandriaVersion;
  if (
    minVersion !== undefined &&
    hostVersion !== undefined &&
    !satisfiesMinVersion(hostVersion, minVersion)
  ) {
    return err(
      appError(
        ErrorCode.enum.PLUGIN_VERSION_MISMATCH,
        `Plugin '${manifest.id}' requires Alexandria >= ${minVersion} ` +
          `(running ${hostVersion})`,
      ),
    );
  }
  return parsed;
}
