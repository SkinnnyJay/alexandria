/**
 * listSources: what has been ingested into this vault.
 *
 * Answers "what have I ingested?" without opening SQLite by hand.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { Source } from "@alexandria/contracts";
import type { SourceStorePort } from "../ports.js";

export async function listSources(
  ports: { sources: SourceStorePort },
  limit?: number,
): Promise<Result<Source[]>> {
  return ports.sources.listSources(limit);
}
