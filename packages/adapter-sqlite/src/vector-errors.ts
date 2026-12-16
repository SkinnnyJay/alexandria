import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

export const logger: ReturnType<typeof createLogger> =
  createLogger("vector-index");

export function unavailable(message: string): Result<never> {
  return err(appError(ErrorCode.enum.RETRIEVAL_INDEX_UNAVAILABLE, message));
}

export function lengthMismatch(
  subject: string,
  length: number,
  dimensions: number,
): Result<never> {
  return err(
    appError(
      ErrorCode.enum.INVARIANT_VIOLATION,
      `${subject} length ${length} !== index dimensions ${dimensions}`,
    ),
  );
}
