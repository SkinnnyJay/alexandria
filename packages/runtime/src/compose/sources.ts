import { fetchText } from "@alexandria/adapter-fetch";
import type { IntakePort, SourceStorePort } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { isNetworkAllowed } from "@alexandria/config";
import { SourceKind } from "@alexandria/contracts";
import { appError, ErrorCode, err } from "@alexandria/errors";
import { AdapterRegistry, FileAdapter, UrlAdapter } from "@alexandria/intake";

export function createAdapterRegistry(
  config: AlexandriaConfig,
  sources: SourceStorePort,
): AdapterRegistry {
  const registry = new AdapterRegistry(sources);
  if (isNetworkAllowed(config)) {
    const suffixes = config.fetchAllowedHostSuffixes;
    registry.registerAdapter(
      new UrlAdapter((uri, opts) =>
        fetchText(uri, {
          ...opts,
          ...(suffixes.length > 0 ? { allowedHostSuffixes: suffixes } : {}),
        }),
      ),
    );
  }
  registry.registerAdapter(
    new FileAdapter({ allowedRoots: [config.vault.path, process.cwd()] }),
  );
  return registry;
}

export function createIntakePort(
  config: AlexandriaConfig,
  registry: AdapterRegistry,
): IntakePort {
  return {
    acquire: async (descriptor) => {
      if (
        descriptor.kind === SourceKind.enum.url &&
        !isNetworkAllowed(config)
      ) {
        return err(
          appError(
            ErrorCode.enum.POLICY_CAPABILITY_DENIED,
            `Network intake blocked by policyLevel=${config.policyLevel}`,
          ),
        );
      }
      return registry.acquire(descriptor);
    },
  };
}
