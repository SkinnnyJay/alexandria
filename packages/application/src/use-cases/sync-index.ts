/**
 * syncIndex: (re)build the search index from the vault.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { SearchPort } from "../ports.js";

/**
 * The index is rebuilt from the vault, but the reading is done by the search
 * adapter itself — this use case needs no vault port of its own.
 */
export async function syncIndex(ports: {
  search: SearchPort;
}): Promise<Result<{ indexed: number }>> {
  return ports.search.rebuildIndex();
}
