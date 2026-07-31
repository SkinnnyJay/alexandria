/**
 * Robust "am I the process entrypoint?" check for ESM.
 * Avoids fragile `import.meta.url === \`file://${argv[1]}\`` comparisons.
 *
 * @packageDocumentation
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Returns true when `importMetaUrl` is the file Node is executing as argv[1].
 * Handles relative paths, absolute paths, and URL-encoding (spaces, etc.).
 */
export function isMainModule(
  importMetaUrl: string,
  argv1: string | undefined = process.argv[1],
): boolean {
  if (argv1 === undefined || argv1.length === 0) return false;
  try {
    return importMetaUrl === pathToFileURL(resolve(argv1)).href;
  } catch {
    return false;
  }
}
