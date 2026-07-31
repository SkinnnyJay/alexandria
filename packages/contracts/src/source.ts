/**
 * Source and SourceRevision: a source is an external resource (URL, file, repo, etc.)
 * A revision is a snapshot of its content at a point in time.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import {
  SourceId,
  SourceRevisionId,
  EvidenceId,
} from "@alexandria/domain";
import { TrustLevel as TrustLevelEnum } from "@alexandria/domain";

export const SourceKind = z.enum([
  "url",         // web page
  "file",        // local or git-tracked file
  "repository",  // git repository
  "pdf",         // PDF document
  "youtube",     // YouTube video
  "api",         // programmatic API response
]);
export type SourceKind = z.infer<typeof SourceKind>;

export const SourceDescriptor = z.object({
  kind: SourceKind,
  uri: z.string().min(1),
  title: z.string().optional(),
  trust: TrustLevelEnum.default("standard"),
});
export type SourceDescriptor = z.infer<typeof SourceDescriptor>;

export const SourceSchema = z.object({
  id: SourceId,
  schemaVersion: z.literal(1),
  kind: SourceKind,
  uri: z.string().min(1),
  title: z.string().optional(),
  trust: TrustLevelEnum,
  tags: z.array(z.string()).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type Source = z.infer<typeof SourceSchema>;

export const SourceRevisionSchema = z.object({
  id: SourceRevisionId,
  schemaVersion: z.literal(1),
  sourceId: SourceId,
  /** Raw extracted text content (trimmed) */
  rawText: z.string(),
  /** Content hash (SHA-256 hex) for dedup */
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** Byte length of rawText (UTF-8) */
  byteSize: z.number().int().nonnegative(),
  fetchedAt: z.string().datetime(),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type SourceRevision = z.infer<typeof SourceRevisionSchema>;

export const EvidenceSchema = z.object({
  id: EvidenceId,
  schemaVersion: z.literal(1),
  sourceId: SourceId,
  revisionId: SourceRevisionId,
  /** Verbatim excerpt from the source */
  excerpt: z.string().min(1),
  /** Start byte offset within rawText */
  offsetStart: z.number().int().nonnegative(),
  /** End byte offset within rawText */
  offsetEnd: z.number().int().nonnegative(),
  extractedAt: z.string().datetime(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;
