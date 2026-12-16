/**
 * SSRF-safe HTTP text fetcher with timeout, size limiting, and IP-pinned connects
 * (mitigates DNS rebinding between resolve and TCP connect).
 *
 * @packageDocumentation
 */
import * as http from "node:http";
import * as https from "node:https";
import type { IncomingMessage } from "node:http";
import type { Result } from "@alexandria/errors";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";
import { resolvePublicAddresses } from "./ssrf-guard.js";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  DEFAULT_MAX_SOURCE_BYTES,
  MAX_FETCH_REDIRECTS,
} from "@alexandria/domain";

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

interface PinnedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

class SourceTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Response body exceeds ${maxBytes} bytes`);
    this.name = "SourceTooLargeError";
  }
}

function pinnedRequest(
  targetUrl: string,
  pinnedIp: string,
  signal: AbortSignal,
  maxBytes: number,
): Promise<PinnedResponse> {
  const parsed = new URL(targetUrl);
  const isHttps = parsed.protocol === "https:";
  const lib = isHttps ? https : http;
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;

  const headers: http.OutgoingHttpHeaders = {
    Host: parsed.host,
    "User-Agent": "Alexandria/1.0",
    Accept: "*/*",
    Connection: "close",
  };

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
      return;
    }

    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: pinnedIp,
        port,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        headers,
        // TLS SNI must be the original hostname, not the IP.
        ...(isHttps ? { servername: parsed.hostname } : {}),
        setHost: false,
      },
      (res: IncomingMessage) => {
        const contentLength = res.headers["content-length"];
        const contentLengthText = Array.isArray(contentLength)
          ? contentLength[0]
          : contentLength;
        const declaredLength = Number(contentLengthText);
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          const error = new SourceTooLargeError(maxBytes);
          res.destroy(error);
          reject(error);
          return;
        }

        const chunks: Buffer[] = [];
        let bytesRead = 0;
        res.on("data", (c: Buffer) => {
          bytesRead += c.byteLength;
          if (bytesRead > maxBytes) {
            res.destroy(new SourceTooLargeError(maxBytes));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", reject);
      },
    );

    const onAbort = (): void => {
      req.destroy(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", (e) => {
      signal.removeEventListener("abort", onAbort);
      reject(e);
    });
    req.end();
  });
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
    let currentUrl = url;

    for (let redirect = 0; redirect <= MAX_FETCH_REDIRECTS; redirect++) {
      const resolved = await resolvePublicAddresses(currentUrl, {
        ...(options.allowedHostSuffixes !== undefined
          ? { allowedHostSuffixes: options.allowedHostSuffixes }
          : {}),
      });
      if (!resolved.ok) return resolved;

      let resp: PinnedResponse;
      try {
        resp = await pinnedRequest(
          currentUrl,
          resolved.value.pinnedIp,
          controller.signal,
          maxBytes,
        );
      } catch (fetchErr) {
        const name = fetchErr instanceof Error ? fetchErr.name : "";
        if (name === "SourceTooLargeError") {
          return err(
            appError(
              ErrorCode.enum.SOURCE_TOO_LARGE,
              `Response body exceeds ${maxBytes} bytes`,
            ),
          );
        }
        if (name === "AbortError") {
          return err(
            appError(
              ErrorCode.enum.NETWORK_TIMEOUT,
              `Request timed out after ${timeoutMs}ms`,
            ),
          );
        }
        const msg =
          fetchErr instanceof Error ? fetchErr.message : String(fetchErr);
        return err(
          appError(ErrorCode.enum.NETWORK_FETCH_FAILED, `Fetch error: ${msg}`),
        );
      }

      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.location;
        const locationStr = Array.isArray(location) ? location[0] : location;
        if (!locationStr) {
          return err(
            appError(
              ErrorCode.enum.NETWORK_FETCH_FAILED,
              "Redirect with no Location header",
            ),
          );
        }
        let nextUrl: string;
        try {
          nextUrl = new URL(locationStr, currentUrl).toString();
        } catch {
          return err(
            appError(
              ErrorCode.enum.NETWORK_FETCH_FAILED,
              `Invalid redirect URL: ${locationStr}`,
            ),
          );
        }
        currentUrl = nextUrl;
        continue;
      }

      if (resp.status < 200 || resp.status >= 300) {
        return err(
          appError(
            ErrorCode.enum.NETWORK_FETCH_FAILED,
            `HTTP ${resp.status} from ${currentUrl}`,
          ),
        );
      }

      if (resp.body.byteLength > maxBytes) {
        return err(
          appError(
            ErrorCode.enum.SOURCE_TOO_LARGE,
            `Response body exceeds ${maxBytes} bytes`,
          ),
        );
      }

      const contentTypeHeader = resp.headers["content-type"];
      const contentType = Array.isArray(contentTypeHeader)
        ? (contentTypeHeader[0] ?? "text/plain")
        : (contentTypeHeader ?? "text/plain");

      return ok({
        text: resp.body.toString("utf-8"),
        contentType,
        finalUrl: currentUrl,
      });
    }

    return err(
      appError(ErrorCode.enum.NETWORK_FETCH_FAILED, "Too many redirects"),
    );
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return err(
        appError(
          ErrorCode.enum.NETWORK_TIMEOUT,
          `Request timed out after ${timeoutMs}ms`,
        ),
      );
    }
    const msg = error instanceof Error ? error.message : String(error);
    return err(appError(ErrorCode.enum.NETWORK_FETCH_FAILED, msg));
  } finally {
    clearTimeout(timer);
  }
}
