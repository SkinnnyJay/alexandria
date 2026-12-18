import { dockerRun, isDockerAvailable } from "@alexandria/adapter-docker";
import type { ResearchPort } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { isDockerAllowed } from "@alexandria/config";
import { appError, ErrorCode, err } from "@alexandria/errors";
import { labWikiRun } from "@alexandria/research";

export function createResearchPort(config: AlexandriaConfig): ResearchPort {
  return {
    runExperiment: async (input) => {
      if (!isDockerAllowed(config)) {
        return err(
          appError(
            ErrorCode.enum.POLICY_CAPABILITY_DENIED,
            `Docker research blocked by policyLevel=${config.policyLevel}`,
          ),
        );
      }
      return labWikiRun(input, {
        isAvailable: isDockerAvailable,
        run: (opts) =>
          dockerRun({
            ...opts,
            allowedImages: config.dockerAllowedImages,
            memory: config.dockerMemory,
            pidsLimit: config.dockerPidsLimit,
          }),
      });
    },
  };
}
