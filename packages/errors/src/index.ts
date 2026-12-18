/**
 * Application errors: typed codes, AppError schema, and Result<T> helper.
 *
 * @packageDocumentation
 */
import { z } from "zod";

export const ErrorCode = z.enum([
  "VAULT_PATH_VIOLATION",
  "VAULT_LOCK_TIMEOUT",
  "VAULT_COMMIT_CONFLICT",
  "VAULT_NOT_INITIALIZED",
  "SOURCE_NOT_FOUND",
  "SOURCE_FETCH_FAILED",
  "SOURCE_TOO_LARGE",
  "SOURCE_UNSUPPORTED_TYPE",
  "NETWORK_SSRF_BLOCKED",
  "NETWORK_FETCH_FAILED",
  "NETWORK_TIMEOUT",
  "PAGE_NOT_FOUND",
  "PAGE_VALIDATION_FAILED",
  "CLAIM_NOT_FOUND",
  "PATCH_INVALID",
  "PATCH_APPROVAL_REQUIRED",
  "PATCH_CONFLICT",
  "WORKFLOW_STEP_FAILED",
  "WORKFLOW_RUN_NOT_FOUND",
  "WORKFLOW_BUDGET_EXCEEDED",
  "LLM_GENERATION_FAILED",
  "LLM_INVALID_RESPONSE",
  "LLM_BUDGET_EXCEEDED",
  "PLUGIN_INVALID_MANIFEST",
  "PLUGIN_CAPABILITY_DENIED",
  "PLUGIN_EXECUTION_FAILED",
  "PLUGIN_VERSION_MISMATCH",
  "POLICY_CAPABILITY_DENIED",
  "DOCKER_RUN_FAILED",
  "DOCKER_NOT_AVAILABLE",
  "RESEARCH_METRIC_PARSE_FAILED",
  "RETRIEVAL_INDEX_UNAVAILABLE",
  "RETRIEVAL_REBUILD_FAILED",
  "SESSION_NOT_FOUND",
  "SESSION_STORE_UNAVAILABLE",
  "RATE_LIMITED",
  "VALIDATION_FAILED",
  "INTERNAL_ERROR",
  "NOT_IMPLEMENTED",
  "INVARIANT_VIOLATION",
]);

export type ErrorCode = z.infer<typeof ErrorCode>;

export const AppErrorSchema = z.object({
  code: ErrorCode,
  message: z.string(),
  details: z.record(z.string(), z.unknown()).optional(),
});

export type AppError = z.infer<typeof AppErrorSchema>;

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

/** Human-readable message for anything thrown or caught. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
