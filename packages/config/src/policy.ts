import type { AlexandriaConfig } from "./schema.js";
import { PolicyLevel } from "./schema.js";

/** Whether LLM compilation is allowed under this config. */
export function isLlmEnabled(config: AlexandriaConfig): boolean {
  if (config.policyLevel === PolicyLevel.enum.offline) return false;
  if (!config.llm.enabled) return false;
  if (config.llm.budgetUsd <= 0) return false;
  return true;
}

function isOnlineLevel({ policyLevel }: AlexandriaConfig): boolean {
  return (
    policyLevel === PolicyLevel.enum.research ||
    policyLevel === PolicyLevel.enum.public
  );
}

/** Whether network acquisition is allowed. */
export function isNetworkAllowed(config: AlexandriaConfig): boolean {
  return isOnlineLevel(config);
}

/** Whether Docker research runs are allowed. */
export function isDockerAllowed(config: AlexandriaConfig): boolean {
  return isOnlineLevel(config);
}
