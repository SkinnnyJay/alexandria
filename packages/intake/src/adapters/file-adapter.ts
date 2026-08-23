/**
 * File source adapter: reads local files from disk within allowlisted roots.
 *
 * @packageDocumentation
 */
import { readFile, lstat, realpath } from "node:fs/promises";
import { resolve, relative, sep, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { newSourceRevisionId } from "@alexandria/domain";
import type { SourceId } from "@alexandria/domain";
import { DEFAULT_MAX_SOURCE_BYTES } from "@alexandria/domain";
import type { SourceRevision } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError } from "@alexandria/errors";
import { computeContentHash } from "../dedup.js";
import type { SourceAdapter, AcquireOptions } from "../types.js";

function uriToPath(uri: string): string {
  if (uri.startsWith("file://")) {
    return fileURLToPath(uri);
  }
  return uri;
}

export interface FileAdapterOptions {
  /** Absolute directories from which file reads are allowed. Defaults to cwd. */
  allowedRoots?: string[];
}

export class FileAdapter implements SourceAdapter {
  readonly kind = "file" as const;
  private readonly allowedRoots: string[];

  constructor(options: FileAdapterOptions = {}) {
    this.allowedRoots = (options.allowedRoots ?? [process.cwd()]).map((r) =>
      resolve(r),
    );
  }

  canHandle(uri: string): boolean {
    return (
      uri.startsWith("file://") || (!uri.includes("://") && uri.length > 0)
    );
  }

  private async assertAllowed(filePath: string): Promise<Result<string>> {
    const abs = isAbsolute(filePath)
      ? resolve(filePath)
      : resolve(process.cwd(), filePath);

    let real: string;
    try {
      const st = await lstat(abs);
      real = st.isSymbolicLink() ? await realpath(abs) : abs;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_FETCH_FAILED", `Cannot read file: ${msg}`));
    }

    const allowed = this.allowedRoots.some((root) => {
      const rel = relative(root, real);
      return (
        rel === "" || (!rel.startsWith("..") && !rel.startsWith(`..${sep}`))
      );
    });

    if (!allowed) {
      return err(
        appError(
          "SOURCE_FETCH_FAILED",
          `File path outside allowlisted roots: ${filePath}`,
        ),
      );
    }

    return ok(real);
  }

  async acquire(
    uri: string,
    options: AcquireOptions = {},
  ): Promise<Result<SourceRevision>> {
    let filePath: string;
    try {
      filePath = uriToPath(uri);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_FETCH_FAILED", `Invalid file URI: ${msg}`));
    }
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_SOURCE_BYTES;

    const allowed = await this.assertAllowed(filePath);
    if (!allowed.ok) return allowed;

    let raw: Buffer;
    try {
      raw = await readFile(allowed.value);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(appError("SOURCE_FETCH_FAILED", `Cannot read file: ${msg}`));
    }

    if (raw.byteLength > maxBytes) {
      return err(
        appError("SOURCE_TOO_LARGE", `File exceeds ${maxBytes} bytes`),
      );
    }

    // Line structure is content, not noise. Collapsing every run of
    // whitespace — newlines included — turned a 25-line Markdown document into
    // one unbroken paragraph: headings, lists and paragraph breaks all gone
    // before the compiler ever saw them, and the page body that reaches Git
    // with it. Normalise line endings and trim trailing space, nothing more.
    const rawText = raw
      .toString("utf-8")
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trim();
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
      metadata: { filePath: allowed.value },
    };

    return ok(revision);
  }
}
