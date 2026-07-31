/**
 * Acquisition, normalization, adapter registry, dedup, tagging, and security scanning.
 *
 * @packageDocumentation
 */
export { computeContentHash } from "./dedup.js";
export type { SourceAdapter, AcquireOptions, FetchTextPort } from "./types.js";
export { UrlAdapter } from "./adapters/url-adapter.js";
export { FileAdapter } from "./adapters/file-adapter.js";
export { AdapterRegistry } from "./registry.js";
export type { SourceStore } from "./registry.js";
