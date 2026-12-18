import type { Result } from "@alexandria/errors";
import { appError, err, errorMessage, ErrorCode } from "@alexandria/errors";

/**
 * Failed-store-operation result: `<message>: <cause>`. Defaults to
 * INTERNAL_ERROR; pass a more specific code where callers branch on it.
 */
export function operationFailed(
  message: string,
  cause: unknown,
  code: ErrorCode = ErrorCode.enum.INTERNAL_ERROR,
): Result<never> {
  return err(appError(code, `${message}: ${errorMessage(cause)}`));
}
