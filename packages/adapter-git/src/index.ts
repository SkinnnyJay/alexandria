/**
 * Git-backed vault adapters for the Alexandria knowledge platform.
 *
 * @packageDocumentation
 */
export { GitVaultAdapter } from "./git-vault.js";
export { ensureVault, mergeRequiredGitignore } from "./ensure-vault.js";
export { withVaultFileLock } from "./vault-lock.js";
