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
import { err, ok, appError } from "@alexandria/errors";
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

/**
 * Types Alexandria can meaningfully read as text.
 *
 * An allowlist rather than a blocklist: an unrecognised binary type decoded as
 * UTF-8 produces plausible-looking garbage rather than an obvious failure, so
 * the safe default is to refuse.
 */
const TEXTUAL_SUBTYPES = [
  "json",
  "xml",
  "yaml",
  "markdown",
  "csv",
  "html",
  "javascript",
  "x-www-form-urlencoded",
];

function isTextualContentType(contentType: string): boolean {
  const essence = (contentType.split(";")[0] ?? "").trim().toLowerCase();
  if (essence === "") return true; // no header: the fetch client already defaulted
  if (essence.startsWith("text/")) return true;
  const subtype = essence.split("/")[1] ?? "";
  return TEXTUAL_SUBTYPES.some(
    (t) => subtype === t || subtype.endsWith(`+${t}`),
  );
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
    if (options.timeoutMs !== undefined)
      fetchOptions.timeoutMs = options.timeoutMs;
    if (options.maxBytes !== undefined)
      fetchOptions.maxBytes = options.maxBytes;

    const fetchResult = await this.fetchText(uri, fetchOptions);
    if (!fetchResult.ok) return err(fetchResult.error);

    const { text: raw, contentType, finalUrl } = fetchResult.value;

    // Nothing upstream filters by type: the fetch client reports the header and
    // defaults to text/plain when it is absent. Without this, a PDF or an image
    // is decoded as UTF-8, hashed, chunked, and compiled into claims made of
    // mojibake — with no error anywhere.
    if (!isTextualContentType(contentType)) {
      return err(
        appError(
          "SOURCE_UNSUPPORTED_TYPE",
          `${finalUrl} returned ${contentType}, which Alexandria cannot read as text. ` +
            `Convert it to Markdown or plain text and ingest the file.`,
          { contentType, uri: finalUrl },
        ),
      );
    }

    const rawText = contentType.includes("html") ? stripHtml(raw) : raw.trim();
    const contentHash = computeContentHash(rawText);
    const byteSize = Buffer.byteLength(rawText, "utf-8");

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
