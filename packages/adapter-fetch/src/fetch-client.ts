/**
 * SSRF-safe HTTP text fetcher with timeout, size limiting, and IP-pinned connects
 * (mitigates DNS rebinding between resolve and TCP connect).
 *
 * @packageDocumentation
 */
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_SOURCE_BYTES,
  MAX_FETCH_REDIRECTS,
} from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { err, ok } from "@alexandria/errors";
import {
  fetchFailed,
  requestError,
  tooLarge,
  unexpectedError,
} from "./fetch-errors.js";
import type { PinnedResponse } from "./pinned-request.js";
import { firstHeader, pinnedRequest } from "./pinned-request.js";
import { resolvePublicAddresses } from "./ssrf-guard.js";

const STATUS_OK_MIN = 200;
const STATUS_REDIRECT_MIN = 300;
const STATUS_CLIENT_ERROR_MIN = 400;
const DEFAULT_CONTENT_TYPE = "text/plain";

export interface FetchTextResult {
  text: string;
  contentType: string;
  finalUrl: string;
}

export interface FetchTextOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Optional hostname allowlist. */
  allowedHostSuffixes?: string[];
}

interface FetchLimits {
  timeoutMs: number;
  maxBytes: number;
  signal: AbortSignal;
  allowedHostSuffixes: string[] | undefined;
}

async function requestPublic(
  url: string,
  limits: FetchLimits,
): Promise<Result<PinnedResponse>> {
  const { allowedHostSuffixes, signal, maxBytes, timeoutMs } = limits;
  const resolved = await resolvePublicAddresses(url, {
    ...(allowedHostSuffixes !== undefined ? { allowedHostSuffixes } : {}),
  });
  if (!resolved.ok) return resolved;
  try {
    return ok(
      await pinnedRequest(url, resolved.value.pinnedIp, signal, maxBytes),
    );
  } catch (error) {
    return err(requestError(error, timeoutMs, maxBytes));
  }
}

function redirectTarget(
  response: PinnedResponse,
  currentUrl: string,
): Result<string> {
  const location = firstHeader(response.headers.location);
  if (!location) {
    return err(fetchFailed("Redirect with no Location header"));
  }
  try {
    return ok(new URL(location, currentUrl).toString());
  } catch {
    return err(fetchFailed(`Invalid redirect URL: ${location}`));
  }
}

function isRedirect({ status }: PinnedResponse): boolean {
  return status >= STATUS_REDIRECT_MIN && status < STATUS_CLIENT_ERROR_MIN;
}

function readResponse(
  response: PinnedResponse,
  url: string,
  maxBytes: number,
): Result<FetchTextResult> {
  const { status, body, headers } = response;
  if (status < STATUS_OK_MIN || status >= STATUS_REDIRECT_MIN) {
    return err(fetchFailed(`HTTP ${status} from ${url}`));
  }
  if (body.byteLength > maxBytes) return err(tooLarge(maxBytes));
  return ok({
    text: body.toString("utf-8"),
    contentType: firstHeader(headers["content-type"]) ?? DEFAULT_CONTENT_TYPE,
    finalUrl: url,
  });
}

async function followRedirects(
  url: string,
  limits: FetchLimits,
): Promise<Result<FetchTextResult>> {
  let currentUrl = url;
  for (let redirect = 0; redirect <= MAX_FETCH_REDIRECTS; redirect++) {
    const response = await requestPublic(currentUrl, limits);
    if (!response.ok) return response;
    if (!isRedirect(response.value)) {
      return readResponse(response.value, currentUrl, limits.maxBytes);
    }
    const next = redirectTarget(response.value, currentUrl);
    if (!next.ok) return next;
    currentUrl = next.value;
  }
  return err(fetchFailed("Too many redirects"));
}

/**
 * Fetches a URL as text. Blocks SSRF targets, pins DNS to a public IP for connect,
 * and re-resolves/re-pins on every redirect.
 */
export async function fetchText(
  url: string,
  options: FetchTextOptions = {},
): Promise<Result<FetchTextResult>> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await followRedirects(url, {
      timeoutMs,
      maxBytes,
      signal: controller.signal,
      allowedHostSuffixes: options.allowedHostSuffixes,
    });
  } catch (error) {
    return err(unexpectedError(error, timeoutMs));
  } finally {
    clearTimeout(timer);
  }
}
