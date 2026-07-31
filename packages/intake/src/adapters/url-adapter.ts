/**
 * URL source adapter: fetches HTTP/HTTPS pages and extracts plain text.
 * Network I/O is injected via FetchTextPort so this package never imports adapters.
 *
 * @packageDocumentation
 */
import { newSourceRevisionId } from "@alexandria/domain";
import type { SourceId } from "@alexandria/domain";
import type { SourceRevision } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok } from "@alexandria/errors";
import { computeContentHash } from "../dedup.js";
import type { SourceAdapter, AcquireOptions, FetchTextPort } from "../types.js";

function stripHtml(html: string): string {
  // Remove script and style blocks entirely
  let text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");

  // Strip remaining tags
  text = text.replace(/<[^>]+>/g, " ");

  // Decode common HTML entities
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");

  // Collapse whitespace
  return text.replace(/\s+/g, " ").trim();
}

export class UrlAdapter implements SourceAdapter {
  readonly kind = "url" as const;

  constructor(private readonly fetchText: FetchTextPort) {}

  canHandle(uri: string): boolean {
    return uri.startsWith("http://") || uri.startsWith("https://");
  }

  async acquire(
    uri: string,
    options: AcquireOptions = {},
  ): Promise<Result<SourceRevision>> {
    const fetchOptions: { timeoutMs?: number; maxBytes?: number } = {};
    if (options.timeoutMs !== undefined) fetchOptions.timeoutMs = options.timeoutMs;
    if (options.maxBytes !== undefined) fetchOptions.maxBytes = options.maxBytes;

    const fetchResult = await this.fetchText(uri, fetchOptions);
    if (!fetchResult.ok) return err(fetchResult.error);

    const { text: raw, contentType, finalUrl } = fetchResult.value;
    const rawText = contentType.includes("html") ? stripHtml(raw) : raw.trim();
    const contentHash = computeContentHash(rawText);
    const byteSize = Buffer.byteLength(rawText, "utf8");

    const revision: SourceRevision = {
      id: newSourceRevisionId(),
      schemaVersion: 1,
      sourceId: "" as SourceId,
      rawText,
      contentHash,
      byteSize,
      fetchedAt: new Date().toISOString(),
      metadata: { contentType, finalUrl },
    };

    return ok(revision);
  }
}
