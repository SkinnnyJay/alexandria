import { PatchId } from "@alexandria/contracts";
import type { AppError } from "@alexandria/errors";
import { ErrorCode } from "@alexandria/errors";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

export const TRANSPORT = "api";

export const HTTP_STATUS = {
  created: 201,
  badRequest: 400,
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  conflict: 409,
  payloadTooLarge: 413,
  tooManyRequests: 429,
  internalError: 500,
  notImplemented: 501,
  badGateway: 502,
} as const;

const CODES_BY_STATUS: ReadonlyArray<
  readonly [ContentfulStatusCode, readonly ErrorCode[]]
> = [
  [
    HTTP_STATUS.notFound,
    [
      ErrorCode.enum.PAGE_NOT_FOUND,
      ErrorCode.enum.SOURCE_NOT_FOUND,
      ErrorCode.enum.SESSION_NOT_FOUND,
      ErrorCode.enum.CLAIM_NOT_FOUND,
    ],
  ],
  [HTTP_STATUS.notImplemented, [ErrorCode.enum.NOT_IMPLEMENTED]],
  [
    HTTP_STATUS.forbidden,
    [
      ErrorCode.enum.POLICY_CAPABILITY_DENIED,
      ErrorCode.enum.PLUGIN_CAPABILITY_DENIED,
      ErrorCode.enum.NETWORK_SSRF_BLOCKED,
    ],
  ],
  [
    HTTP_STATUS.badRequest,
    [
      ErrorCode.enum.PATCH_INVALID,
      ErrorCode.enum.PAGE_VALIDATION_FAILED,
      ErrorCode.enum.SOURCE_UNSUPPORTED_TYPE,
      ErrorCode.enum.SOURCE_TOO_LARGE,
      ErrorCode.enum.VAULT_PATH_VIOLATION,
      ErrorCode.enum.VALIDATION_FAILED,
    ],
  ],
  [
    HTTP_STATUS.conflict,
    [
      ErrorCode.enum.PATCH_APPROVAL_REQUIRED,
      ErrorCode.enum.PATCH_CONFLICT,
      ErrorCode.enum.VAULT_COMMIT_CONFLICT,
      ErrorCode.enum.VAULT_LOCK_TIMEOUT,
    ],
  ],
  [
    HTTP_STATUS.badGateway,
    [
      ErrorCode.enum.SOURCE_FETCH_FAILED,
      ErrorCode.enum.NETWORK_FETCH_FAILED,
      ErrorCode.enum.NETWORK_TIMEOUT,
    ],
  ],
  [
    HTTP_STATUS.tooManyRequests,
    [
      ErrorCode.enum.LLM_BUDGET_EXCEEDED,
      ErrorCode.enum.WORKFLOW_BUDGET_EXCEEDED,
      ErrorCode.enum.RATE_LIMITED,
    ],
  ],
];

function httpStatus(code: ErrorCode): ContentfulStatusCode {
  const match = CODES_BY_STATUS.find(([, codes]) => codes.includes(code));
  return match?.[0] ?? HTTP_STATUS.internalError;
}

function errorBody(error: AppError) {
  return { error: { code: error.code, message: error.message } };
}

export function failure(c: Context, error: AppError) {
  return c.json(errorBody(error), httpStatus(error.code));
}

export function refuse(
  c: Context,
  code: ErrorCode,
  message: string,
  status: ContentfulStatusCode = HTTP_STATUS.badRequest,
) {
  return c.json(errorBody({ code, message }), status);
}

export function invalidPatchId(c: Context) {
  return refuse(c, ErrorCode.enum.PATCH_INVALID, "Invalid patch ID");
}

export function patchIdParam(raw: string | undefined): PatchId | undefined {
  const parsed = PatchId.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export async function readJson<T>(c: Context): Promise<T | undefined> {
  try {
    return (await c.req.json()) as T;
  } catch {
    return undefined;
  }
}
