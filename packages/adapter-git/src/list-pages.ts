import { readFile } from "node:fs/promises";
import type { KnowledgePage } from "@alexandria/contracts";
import type { PageKind } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import { buildPage, parseFrontmatter } from "@alexandria/vault";
import type { SimpleGit } from "simple-git";
import { ENCODING } from "./encoding.js";
import { log } from "./logger.js";
import { errorMessage } from "./messages.js";

// Bounds how many raw documents are resident at once.
const LIST_PAGES_READ_CONCURRENCY = 16;

export interface PageFilter {
  kind?: PageKind;
  tags?: string[];
}

export type PathResolver = (path: string) => Result<string>;

async function trackedMarkdown(git: SimpleGit): Promise<Result<string[]>> {
  let lsOutput: string;
  try {
    lsOutput = await git.raw(["ls-files", "--cached", "--full-name"]);
  } catch (e) {
    return err(
      appError(
        ErrorCode.enum.VAULT_NOT_INITIALIZED,
        `git ls-files failed: ${errorMessage(e)}`,
      ),
    );
  }
  return ok(
    lsOutput
      .split("\n")
      .map((f) => f.trim())
      .filter((f) => f.endsWith(".md") && f.length > 0),
  );
}

async function readOne(
  resolvePath: PathResolver,
  relPath: string,
): Promise<string | null> {
  const abs = resolvePath(relPath);
  if (!abs.ok) {
    log.warn({ relPath, error: abs.error.message }, "Skipping unsafe path");
    return null;
  }
  try {
    return await readFile(abs.value, ENCODING);
  } catch {
    log.warn({ relPath }, "Skipping unreadable file");
    return null;
  }
}

function toPage(relPath: string, content: string): KnowledgePage | null {
  const parsed = parseFrontmatter(content);
  if (!parsed.ok) {
    log.warn(
      { relPath, error: parsed.error.message },
      "Skipping unparseable file",
    );
    return null;
  }
  const page = buildPage(parsed.value.frontmatter, parsed.value.body);
  if (!page.ok) {
    log.warn({ relPath, error: page.error.message }, "Skipping invalid page");
    return null;
  }
  return page.value;
}

function matches(page: KnowledgePage, filter: PageFilter | undefined): boolean {
  if (filter === undefined) return true;
  if (filter.kind !== undefined && page.kind !== filter.kind) return false;
  if (filter.tags === undefined || filter.tags.length === 0) return true;
  const pageTags = new Set(page.tags);
  return filter.tags.every((t) => pageTags.has(t));
}

async function readChunk(
  resolvePath: PathResolver,
  chunk: string[],
): Promise<KnowledgePage[]> {
  const contents = await Promise.all(
    chunk.map((relPath) => readOne(resolvePath, relPath)),
  );
  return chunk.flatMap((relPath, offset) => {
    const content = contents[offset];
    if (content === null || content === undefined) return [];
    const page = toPage(relPath, content);
    return page === null ? [] : [page];
  });
}

export async function listTrackedPages(
  git: SimpleGit,
  resolvePath: PathResolver,
  filter?: PageFilter,
): Promise<Result<KnowledgePage[]>> {
  const files = await trackedMarkdown(git);
  if (!files.ok) return files;

  const pages: KnowledgePage[] = [];
  const step = LIST_PAGES_READ_CONCURRENCY;
  for (let start = 0; start < files.value.length; start += step) {
    const chunk = files.value.slice(start, start + step);
    const read = await readChunk(resolvePath, chunk);
    pages.push(...read.filter((page) => matches(page, filter)));
  }
  return ok(pages);
}
