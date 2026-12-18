/**
 * File source adapter: reads local files from disk within allowlisted roots.
 *
 * @packageDocumentation
 */
import { ENCODING } from "../encoding.js";
import { open, realpath, stat } from "node:fs/promises";
import { resolve, relative, sep, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { newSourceRevisionId } from "@alexandria/domain";
import type { SourceId } from "@alexandria/domain";
import { DEFAULT_MAX_SOURCE_BYTES } from "@alexandria/domain";
import type { SourceRevision } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";
import { computeContentHash } from "../dedup.js";
import type { SourceAdapter, AcquireOptions } from "../types.js";

/**
 * Read at most `maxBytes + 1` bytes so an oversized file is detected without
 * loading it: the extra byte is the proof that it is over the limit.
 */
async function readBounded(path: string, maxBytes: number): Promise<Buffer> {
  const info = await stat(path);
  const limit = maxBytes + 1;
  const handle = await open(path, "r");
  try {
    // A regular file's size caps the allocation; anything else (pipe, device)
    // reports 0 and is still bounded by `limit`.
    const buffer = Buffer.alloc(
      info.isFile() ? Math.min(info.size + 1, limit) : limit,
    );
    let filled = 0;
    while (filled < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.length - filled,
        null,
      );
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return buffer.subarray(0, filled);
  } finally {
    await handle.close();
  }
}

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

  // `real` is what gets read; `path` is the caller's spelling, kept for metadata.
  private async assertAllowed(
    filePath: string,
  ): Promise<Result<{ real: string; path: string }>> {
    const abs = isAbsolute(filePath)
      ? resolve(filePath)
      : resolve(process.cwd(), filePath);

    // Resolve every component: a symlinked parent directory escapes as well as
    // a symlinked file. Roots are resolved too, so both sides compare alike.
    let real: string;
    try {
      real = await realpath(abs);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SOURCE_FETCH_FAILED,
          `Cannot read file: ${msg}`,
        ),
      );
    }

    const roots = await Promise.all(
      this.allowedRoots.map((root) => realpath(root).catch(() => root)),
    );
    const allowed = roots.some((root) => {
      const rel = relative(root, real);
      return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    });

    if (!allowed) {
      return err(
        appError(
          ErrorCode.enum.SOURCE_FETCH_FAILED,
          `File path outside allowlisted roots: ${filePath}`,
        ),
      );
    }

    return ok({ real, path: abs });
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
      return err(
        appError(
          ErrorCode.enum.SOURCE_FETCH_FAILED,
          `Invalid file URI: ${msg}`,
        ),
      );
    }
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_SOURCE_BYTES;

    const allowed = await this.assertAllowed(filePath);
    if (!allowed.ok) return allowed;

    let raw: Buffer;
    try {
      raw = await readBounded(allowed.value.real, maxBytes);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return err(
        appError(
          ErrorCode.enum.SOURCE_FETCH_FAILED,
          `Cannot read file: ${msg}`,
        ),
      );
    }

    if (raw.byteLength > maxBytes) {
      return err(
        appError(
          ErrorCode.enum.SOURCE_TOO_LARGE,
          `File exceeds ${maxBytes} bytes`,
        ),
      );
    }

    const rawText = raw
      .toString(ENCODING)
      .replace(/\r\n?/g, "\n")
      .replace(/[ \t]+$/gm, "")
      .trim();
    const contentHash = computeContentHash(rawText);
    const byteSize = Buffer.byteLength(rawText, ENCODING);

    const revision: SourceRevision = {
      id: newSourceRevisionId(),
      schemaVersion: 1,
      sourceId: "" as SourceId,
      rawText,
      contentHash,
      byteSize,
      fetchedAt: new Date().toISOString(),
      metadata: { filePath: allowed.value.path },
    };

    return ok(revision);
  }
}
