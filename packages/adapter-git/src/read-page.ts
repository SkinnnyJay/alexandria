import { readFile } from "node:fs/promises";
import type { KnowledgePage } from "@alexandria/contracts";
import type { VaultPath } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import { buildPage, parseFrontmatter } from "@alexandria/vault";
import { ENCODING } from "./encoding.js";
import type { PathResolver } from "./list-pages.js";
import { errorMessage } from "./messages.js";

export async function readPage(
  resolvePath: PathResolver,
  path: VaultPath,
): Promise<Result<KnowledgePage>> {
  const abs = resolvePath(path);
  if (!abs.ok) return abs;

  let content: string;
  try {
    content = await readFile(abs.value, ENCODING);
  } catch (e) {
    return err(
      appError(
        ErrorCode.enum.PAGE_NOT_FOUND,
        `Page not found at ${path}: ${errorMessage(e)}`,
      ),
    );
  }

  const parsed = parseFrontmatter(content);
  if (!parsed.ok) return parsed;

  return buildPage(parsed.value.frontmatter, parsed.value.body);
}

export async function readRawPage(
  resolvePath: PathResolver,
  path: VaultPath,
): Promise<Result<string | undefined>> {
  const abs = resolvePath(path);
  if (!abs.ok) return abs;
  try {
    return ok(await readFile(abs.value, ENCODING));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "EISDIR") return ok(undefined);
    return err(
      appError(
        ErrorCode.enum.PAGE_NOT_FOUND,
        `Could not read ${path}: ${errorMessage(e)}`,
      ),
    );
  }
}
