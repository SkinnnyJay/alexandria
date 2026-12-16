/**
 * Adapter registry: routes URIs to the correct SourceAdapter and builds
 * Source + SourceRevision pairs.
 *
 * Persistence of revisions is the caller's job (after upsertSource) so FK
 * constraints are satisfied. This registry only reads for content-hash dedup.
 *
 * @packageDocumentation
 */
import { newSourceId, newSourceRevisionId } from "@alexandria/domain";
import type {
  Source,
  SourceRevision,
  SourceDescriptor,
  SourceKind,
} from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";
import type { SourceAdapter, AcquireOptions } from "./types.js";

export interface SourceStore {
  findSourceByUri(uri: string): Promise<Result<Source | undefined>>;
  findByContentHash(hash: string): Promise<Result<SourceRevision | undefined>>;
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
        ErrorCode.enum.SOURCE_UNSUPPORTED_TYPE,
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
    let source: Source | undefined;

    if (this.store) {
      const sourceResult = await this.store.findSourceByUri(descriptor.uri);
      if (!sourceResult.ok) return err(sourceResult.error);
      source = sourceResult.value;

      const existingResult = await this.store.findByContentHash(
        partialRevision.contentHash,
      );
      if (!existingResult.ok) return err(existingResult.error);
      if (
        source !== undefined &&
        existingResult.value?.sourceId === source.id
      ) {
        const existing = existingResult.value;
        return ok({ source, revision: existing });
      }
    }

    const resolvedSource = source ?? buildSource(descriptor, newSourceId());

    const revision: SourceRevision = {
      ...partialRevision,
      id: newSourceRevisionId(),
      sourceId: resolvedSource.id,
    };

    return ok({ source: resolvedSource, revision });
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
