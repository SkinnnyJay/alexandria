/**
 * Vault path validation and normalization.
 * Enforces the VaultPath contract: relative, no '..', no absolute paths,
 * and resolved absolute paths that stay inside the vault root.
 *
 * @packageDocumentation
 */
import { realpathSync } from "node:fs";
import { resolve, basename, dirname, sep } from "node:path";
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { VaultPath } from "@alexandria/domain";

/**
 * Validate a raw string as a `VaultPath`.
 * Returns the validated `VaultPath` or a `VAULT_PATH_VIOLATION` error.
 */
export function validateVaultPath(path: string): Result<VaultPath> {
  const result = VaultPath.safeParse(path);
  if (!result.success) {
    const msg = result.error.issues.map((i) => i.message).join("; ");
    return err(appError("VAULT_PATH_VIOLATION", msg));
  }
  return ok(result.data);
}

/**
 * Normalize a vault path: trim whitespace, replace backslashes with forward
 * slashes, collapse duplicate slashes, and strip a leading slash if present.
 */
export function normalizePath(path: string): string {
  return path
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\//, "");
}

/**
 * Resolve symlinks in the deepest existing ancestor of `absPath`, then re-append
 * the segments that do not exist yet. Unlike `realpathSync`, this works for
 * paths that have not been created, and unlike an `lstat` of the leaf it also
 * canonicalizes symlinked parent directories.
 * Throws whatever `realpathSync` throws for non-`ENOENT` failures.
 */
function canonicalize(absPath: string): string {
  const missing: string[] = [];
  let current = absPath;
  for (;;) {
    try {
      return resolve(realpathSync(current), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(current, ...missing);
      missing.unshift(basename(current));
      current = parent;
    }
  }
}

/**
 * Resolve `relativePath` under `vaultRoot` and ensure it cannot escape the root
 * via `..`, absolute segments, or symlink traversal (of the leaf or of any
 * parent directory).
 * Returns the lexical absolute path — canonicalization is used for the
 * containment check only, so callers write to the path they asked for.
 */
export function resolveContainedPath(
  vaultRoot: string,
  relativePath: string,
): Result<string> {
  const normalized = normalizePath(relativePath);
  const pathResult = validateVaultPath(normalized);
  if (!pathResult.ok) return pathResult;

  let rootReal: string;
  try {
    rootReal = realpathSync(vaultRoot);
  } catch {
    rootReal = resolve(vaultRoot);
  }

  const absPath = resolve(rootReal, pathResult.value);

  let canonical: string;
  try {
    canonical = canonicalize(absPath);
  } catch {
    return err(
      appError("VAULT_PATH_VIOLATION", `Cannot inspect path: ${relativePath}`),
    );
  }

  if (canonical !== rootReal && !canonical.startsWith(rootReal + sep)) {
    return err(
      appError(
        "VAULT_PATH_VIOLATION",
        `Path escapes vault root: ${relativePath}`,
      ),
    );
  }

  return ok(absPath);
}
