/**
 * listSources: what has been ingested into this vault.
 *
 * `sources` and `source_revisions` were written on every intake and read by
 * nothing, so "what have I ingested?" could only be answered by opening
 * SQLite by hand.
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
