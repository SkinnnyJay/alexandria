/**
 * Shared types for source adapters.
 *
 * @packageDocumentation
 */
import type { TrustLevel } from "@alexandria/domain";
import type { SourceKind, SourceRevision } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";

export interface AcquireOptions {
  trust?: TrustLevel;
  timeoutMs?: number;
  maxBytes?: number;
}

/** Injected network fetcher — implemented by adapter-fetch at the composition root. */
export interface FetchTextPort {
  (
    uri: string,
    options?: { timeoutMs?: number; maxBytes?: number },
  ): Promise<Result<{ text: string; contentType: string; finalUrl: string }>>;
}

export interface SourceAdapter {
  readonly kind: SourceKind;
  canHandle(uri: string): boolean;
  acquire(
    uri: string,
    options?: AcquireOptions,
  ): Promise<Result<SourceRevision>>;
}
