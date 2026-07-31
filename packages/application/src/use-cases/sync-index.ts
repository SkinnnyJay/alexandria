/**
 * syncIndex: (re)build the search index from the vault.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { KnowledgeVaultPort, SearchPort } from "../ports.js";

export async function syncIndex(
  ports: { vault: KnowledgeVaultPort; search: SearchPort },
): Promise<Result<{ indexed: number }>> {
  return ports.search.rebuildIndex();
}
