/**
 * Adapter registry: routes URIs to the correct SourceAdapter and builds
 * Source + SourceRevision pairs.
 *
 * Persistence of revisions is the caller's job (after upsertSource) so FK
 * constraints are satisfied. This registry only reads for content-hash dedup.
 *
 * @packageDocumentation
 */
import {
  newSourceId,
  newSourceRevisionId,
} from "@alexandria/domain";
import type {
  Source,
  SourceRevision,
  SourceDescriptor,
  SourceKind,
} from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError } from "@alexandria/errors";
import type { SourceAdapter, AcquireOptions } from "./types.js";

export interface SourceStore {
  findByContentHash(
    hash: string,
  ): Promise<Result<SourceRevision | undefined>>;
}

export class AdapterRegistry {
  private readonly adapters = new Map<SourceKind, SourceAdapter>();

  constructor(private readonly store?: SourceStore) {}

  registerAdapter(adapter: SourceAdapter): void {
    this.adapters.set(adapter.kind, adapter);
  }

  getAdapter(uri: string): Result<SourceAdapter> {
    for (const adapter of this.adapters.values()) {
      if (adapter.canHandle(uri)) return ok(adapter);
    }
    return err(
      appError(
        "SOURCE_UNSUPPORTED_TYPE",
        `No adapter found for URI: ${uri}`,
      ),
    );
  }

  async acquire(
    descriptor: SourceDescriptor,
    acquireOptions?: AcquireOptions,
  ): Promise<Result<{ source: Source; revision: SourceRevision }>> {
    const adapterResult = this.getAdapter(descriptor.uri);
    if (!adapterResult.ok) return err(adapterResult.error);

    const adapter = adapterResult.value;
    const revResult = await adapter.acquire(descriptor.uri, {
      trust: descriptor.trust,
      ...acquireOptions,
    });

    if (!revResult.ok) return err(revResult.error);

    const partialRevision = revResult.value;

    if (this.store) {
      const existingResult = await this.store.findByContentHash(
        partialRevision.contentHash,
      );
      if (!existingResult.ok) return err(existingResult.error);
      if (existingResult.value !== undefined) {
        const existing = existingResult.value;
        const source = buildSource(descriptor, existing.sourceId);
        return ok({ source, revision: existing });
      }
    }

    const sourceId = newSourceId();
    const now = new Date().toISOString();
    const source: Source = buildSource(descriptor, sourceId, now);

    const revision: SourceRevision = {
      ...partialRevision,
      id: newSourceRevisionId(),
      sourceId,
    };

    return ok({ source, revision });
  }
}

function buildSource(
  descriptor: SourceDescriptor,
  sourceId: ReturnType<typeof newSourceId>,
  now: string = new Date().toISOString(),
): Source {
  const base = {
    id: sourceId,
    schemaVersion: 1 as const,
    kind: descriptor.kind,
    uri: descriptor.uri,
    trust: descriptor.trust,
    tags: [],
    createdAt: now,
    updatedAt: now,
  };

  if (descriptor.title !== undefined) {
    return { ...base, title: descriptor.title };
  }
  return base;
}
