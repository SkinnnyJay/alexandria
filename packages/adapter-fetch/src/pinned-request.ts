import * as http from "node:http";
import type { IncomingMessage } from "node:http";
import * as https from "node:https";
import { HTTPS_PROTOCOL } from "./protocols.js";

export const ABORT_ERROR_NAME = "AbortError";

const HTTPS_PORT = 443;
const HTTP_PORT = 80;

export interface PinnedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export class SourceTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Response body exceeds ${maxBytes} bytes`);
    this.name = "SourceTooLargeError";
  }
}

export function firstHeader(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function abortError(): Error {
  return Object.assign(new Error("Aborted"), { name: ABORT_ERROR_NAME });
}

function requestOptions(parsed: URL, pinnedIp: string): https.RequestOptions {
  const isHttps = parsed.protocol === HTTPS_PROTOCOL;
  const defaultPort = isHttps ? HTTPS_PORT : HTTP_PORT;
  return {
    protocol: parsed.protocol,
    hostname: pinnedIp,
    port: parsed.port ? Number(parsed.port) : defaultPort,
    path: `${parsed.pathname}${parsed.search}`,
    method: "GET",
    headers: {
      Host: parsed.host,
      "User-Agent": "Alexandria/1.0",
      Accept: "*/*",
      Connection: "close",
    },
    // TLS SNI must be the original hostname, not the IP.
    ...(isHttps ? { servername: parsed.hostname } : {}),
    setHost: false,
  };
}

function readBody(
  res: IncomingMessage,
  maxBytes: number,
  resolve: (response: PinnedResponse) => void,
  reject: (error: unknown) => void,
): void {
  const declaredLength = Number(firstHeader(res.headers["content-length"]));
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
}

export function pinnedRequest(
  targetUrl: string,
  pinnedIp: string,
  signal: AbortSignal,
  maxBytes: number,
): Promise<PinnedResponse> {
  const parsed = new URL(targetUrl);
  const lib = parsed.protocol === HTTPS_PROTOCOL ? https : http;

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }

    const req = lib.request(requestOptions(parsed, pinnedIp), (res) =>
      readBody(res, maxBytes, resolve, reject),
    );

    const onAbort = (): void => {
      req.destroy(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("error", (e) => {
      signal.removeEventListener("abort", onAbort);
      reject(e);
    });
    req.end();
  });
}
