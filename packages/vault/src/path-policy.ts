/**
 * Vault path validation and normalization.
 * Enforces the VaultPath contract: relative, no '..', no absolute paths,
 * and resolved absolute paths that stay inside the vault root.
 *
 * @packageDocumentation
 */
import { realpathSync, lstatSync, existsSync } from "node:fs";
import { resolve, relative, sep } from "node:path";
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
 * Resolve `relativePath` under `vaultRoot` and ensure it cannot escape the root
 * via `..`, absolute segments, or symlink traversal.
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
  const rel = relative(rootReal, absPath);
  if (rel.startsWith("..") || rel.startsWith(`..${sep}`) || rel === "..") {
    return err(
      appError(
        "VAULT_PATH_VIOLATION",
        `Path escapes vault root: ${relativePath}`,
      ),
    );
  }

  // Reject symlinks that point outside the vault (existing paths only).
  if (existsSync(absPath)) {
    try {
      const st = lstatSync(absPath);
      if (st.isSymbolicLink()) {
        const linkReal = realpathSync(absPath);
        const linkRel = relative(rootReal, linkReal);
        if (linkRel.startsWith("..") || linkRel.startsWith(`..${sep}`)) {
          return err(
            appError(
              "VAULT_PATH_VIOLATION",
              `Symlink escapes vault root: ${relativePath}`,
            ),
          );
        }
      }
    } catch {
      return err(
        appError("VAULT_PATH_VIOLATION", `Cannot inspect path: ${relativePath}`),
      );
    }
  }

  return ok(absPath);
}
