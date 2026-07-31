/**
 * initVault: create and configure a new Alexandria vault.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { KnowledgeWriterPort } from "../ports.js";

export async function initVault(
  vaultPath: string,
  ports: { writer: KnowledgeWriterPort },
): Promise<Result<void>> {
  return ports.writer.initVault(vaultPath);
}
