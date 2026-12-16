import type { PluginManifest } from "@alexandria/contracts";
import type { Capability } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";

export type PluginPolicyLevel = "offline" | "local" | "research" | "public";

const ONLINE_LEVELS: readonly PluginPolicyLevel[] = ["research", "public"];

function isCapabilityAllowed(
  capability: Capability,
  policyLevel: PluginPolicyLevel,
): boolean {
  if (capability === "network" || capability === "process:docker") {
    return ONLINE_LEVELS.includes(policyLevel);
  }
  return !(policyLevel === "offline" && capability === "model:invoke");
}

export function checkManifestCapabilities(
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
