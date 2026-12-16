import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";

function invalid(message: string): Result<never> {
  return err(appError(ErrorCode.enum.PLUGIN_INVALID_MANIFEST, message));
}

function escapes(rel: string): boolean {
  return (
    rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)
  );
}

export async function resolveContainedEntry(
  pluginDir: string,
  entry: string,
): Promise<Result<string>> {
  if (entry.includes("\0") || isAbsolute(entry)) {
    return invalid(
      `Plugin entry must be a relative path inside the plugin directory (got ${entry})`,
    );
  }

  let root: string;
  try {
    root = await realpath(pluginDir);
  } catch {
    root = resolve(pluginDir);
  }

  const candidate = resolve(root, entry);
  let resolvedEntry = candidate;
  try {
    resolvedEntry = await realpath(candidate);
  } catch {
    // Missing files are reported by the import that follows.
  }

  if (escapes(relative(root, resolvedEntry))) {
    return invalid(`Plugin entry escapes plugin directory: ${entry}`);
  }
  return ok(resolvedEntry);
}
