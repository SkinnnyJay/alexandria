import type { AppError } from "@alexandria/errors";
import { appError, ErrorCode } from "@alexandria/errors";
import { ABORT_ERROR_NAME } from "./pinned-request.js";

export function fetchFailed(message: string): AppError {
  return appError(ErrorCode.enum.NETWORK_FETCH_FAILED, message);
}

export function tooLarge(maxBytes: number): AppError {
  return appError(
    ErrorCode.enum.SOURCE_TOO_LARGE,
    `Response body exceeds ${maxBytes} bytes`,
  );
}

function timedOut(timeoutMs: number): AppError {
  return appError(
    ErrorCode.enum.NETWORK_TIMEOUT,
    `Request timed out after ${timeoutMs}ms`,
  );
}

/** Classify a failure raised while the request was in flight. */
export function requestError(
  error: unknown,
  timeoutMs: number,
  maxBytes: number,
): AppError {
  const name = error instanceof Error ? error.name : "";
  if (name === "SourceTooLargeError") return tooLarge(maxBytes);
  if (name === ABORT_ERROR_NAME) return timedOut(timeoutMs);
  const msg = error instanceof Error ? error.message : String(error);
  return fetchFailed(`Fetch error: ${msg}`);
}

/** Classify anything thrown outside the request itself. */
export function unexpectedError(error: unknown, timeoutMs: number): AppError {
  if (error instanceof Error && error.name === ABORT_ERROR_NAME) {
    return timedOut(timeoutMs);
  }
  const msg = error instanceof Error ? error.message : String(error);
  return fetchFailed(msg);
}
