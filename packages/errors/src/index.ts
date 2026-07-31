/**
 * Application errors: typed codes, AppError schema, and Result<T> helper.
 *
 * @packageDocumentation
 */
import { z } from "zod";

// ── Error codes ────────────────────────────────────────────────────────────────

export const ErrorCode = z.enum([
  // Vault
  "VAULT_NOT_FOUND",
  "VAULT_PATH_VIOLATION",
  "VAULT_LOCK_TIMEOUT",
  "VAULT_COMMIT_CONFLICT",
  "VAULT_NOT_INITIALIZED",
  // Source / intake
  "SOURCE_NOT_FOUND",
  "SOURCE_FETCH_FAILED",
  "SOURCE_TOO_LARGE",
  "SOURCE_UNSUPPORTED_TYPE",
  // Network / SSRF
  "NETWORK_SSRF_BLOCKED",
  "NETWORK_FETCH_FAILED",
  "NETWORK_TIMEOUT",
  "NETWORK_REDIRECT_BLOCKED",
  // Pages / patches
  "PAGE_NOT_FOUND",
  "PAGE_VALIDATION_FAILED",
  "PATCH_INVALID",
  "PATCH_CONFLICT",
  "PATCH_APPROVAL_REQUIRED",
  // Workflow
  "WORKFLOW_STEP_FAILED",
  "WORKFLOW_BUDGET_EXCEEDED",
  "WORKFLOW_CHECKPOINT_FAILED",
  "WORKFLOW_TIMEOUT",
  // LLM
  "LLM_GENERATION_FAILED",
  "LLM_INVALID_RESPONSE",
  "LLM_BUDGET_EXCEEDED",
  "LLM_CONTEXT_TOO_LARGE",
  // Plugins
  "PLUGIN_INVALID_MANIFEST",
  "PLUGIN_CAPABILITY_DENIED",
  "PLUGIN_EXECUTION_FAILED",
  "PLUGIN_VERSION_MISMATCH",
  // Approval / policy
  "APPROVAL_REQUIRED",
  "APPROVAL_REJECTED",
  "APPROVAL_GATEWAY_UNAVAILABLE",
  "POLICY_CAPABILITY_DENIED",
  // Docker / research
  "DOCKER_RUN_FAILED",
  "DOCKER_NOT_AVAILABLE",
  "RESEARCH_METRIC_PARSE_FAILED",
  "RESEARCH_SPEC_INVALID",
  // Retrieval
  "RETRIEVAL_INDEX_UNAVAILABLE",
  "RETRIEVAL_REBUILD_FAILED",
  // Session
  "SESSION_NOT_FOUND",
  "SESSION_STORE_UNAVAILABLE",
  // Transport / throttling
  "RATE_LIMITED",
  // Internal
  "INTERNAL_ERROR",
  "NOT_IMPLEMENTED",
  "INVARIANT_VIOLATION",
]);

export type ErrorCode = z.infer<typeof ErrorCode>;

// ── AppError ───────────────────────────────────────────────────────────────────

export const AppErrorSchema = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type AppError = z.infer<typeof AppErrorSchema>;

// ── Result<T, E> ───────────────────────────────────────────────────────────────

export type Result<T, E = AppError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E = AppError>(error: E): Result<never, E> {
  return { ok: false, error };
}

export function isOk<T, E>(r: Result<T, E>): r is { ok: true; value: T } {
  return r.ok;
}

export function isErr<T, E>(r: Result<T, E>): r is { ok: false; error: E } {
  return !r.ok;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

export function appError(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): AppError {
  return details !== undefined ? { code, message, details } : { code, message };
}

export function mapResult<T, U, E>(
  result: Result<T, E>,
  fn: (value: T) => U,
): Result<U, E> {
  return result.ok ? ok(fn(result.value)) : result;
}

export function flatMapResult<T, U, E>(
  result: Result<T, E>,
  fn: (value: T) => Result<U, E>,
): Result<U, E> {
  return result.ok ? fn(result.value) : result;
}

/** Throw if err, return unwrapped value if ok. Only use in tests / CLI. */
export function unwrap<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`Result.unwrap() called on Err: ${result.error.message}`);
  }
  return result.value;
}
