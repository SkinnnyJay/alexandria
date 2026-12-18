/**
 * SSRF protection: hostname deny lists, private-IP blocking, and DNS checks.
 * Callers should connect to a pinned public IP (see resolvePublicAddresses)
 * to prevent DNS rebinding between check and connect.
 *
 * @packageDocumentation
 */
import { lookup as defaultLookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import {
  embeddedIpv4,
  IP_VERSION_4,
  IP_VERSION_6,
  isGlobalIpv6,
} from "./ip-ranges.js";
import { HTTPS_PROTOCOL } from "./protocols.js";

export type DnsLookup = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.google.com",
  "metadata",
]);

const PRIVATE_IP_PATTERNS: ReadonlyArray<RegExp> = [
  /^0\./,
  /^127\./,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^192\.(0\.0|0\.2|31\.196|52\.193|88\.99|168|175\.48)\./,
  /^198\.(1[89]|51\.100)\./,
  /^203\.0\.113\./,
  /^(22[4-9]|23\d|24\d|25[0-5])\./,
  /^::1$/,
  /^::$/,
];

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  // The patterns are textual prefixes: only an actual IP literal may be tested,
  // or a hostname like `10.example.com` would match `^10\.`.
  if (isIP(normalized) === 0) return false;
  if (PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (isIP(normalized) !== IP_VERSION_6) return false;
  const embedded = embeddedIpv4(normalized);
  if (embedded !== undefined) return isPrivateIp(embedded);
  return !isGlobalIpv6(normalized);
}

/**
 * Synchronous hostname/scheme check (no DNS).
 */
export function isSsrfBlocked(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }

  const { protocol, hostname } = parsed;

  if (protocol !== "http:" && protocol !== HTTPS_PROTOCOL) {
    return true;
  }

  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");

  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (host.endsWith(".local")) return true;
  if (host.endsWith(".internal")) return true;
  if (isPrivateIp(host)) return true;

  return false;
}

export interface ResolvedTarget {
  /** Original URL */
  url: string;
  hostname: string;
  /** Public IP chosen for the TCP connect (rebinding-safe). */
  pinnedIp: string;
  /** All resolved public addresses (for diagnostics). */
  publicAddresses: string[];
  /** Machine-readable block reason when rejected (audit logs). */
  blockReason?: string;
}

export interface SsrfOptions {
  /**
   * When set, hostname must end with one of these suffixes (after private-IP checks).
   * Empty/undefined = no allowlist (deny-list only).
   */
  allowedHostSuffixes?: string[];
}

function hostAllowedBySuffix(
  hostname: string,
  suffixes: string[] | undefined,
): boolean {
  if (suffixes === undefined || suffixes.length === 0) return true;
  const host = hostname.toLowerCase();
  return suffixes.some(
    (s) => host === s.toLowerCase() || host.endsWith(`.${s.toLowerCase()}`),
  );
}

function blocked(message: string, reason: string): Result<never> {
  return err(
    appError(ErrorCode.enum.NETWORK_SSRF_BLOCKED, message, { reason }),
  );
}

const systemLookup: DnsLookup = async (hostname, options) => {
  const records = await defaultLookup(hostname, options);
  return Array.isArray(records) ? records : [records];
};

/** Scheme, hostname and allowlist checks that need no DNS. */
function checkHostname(
  url: string,
  allowedHostSuffixes: string[] | undefined,
): Result<string> {
  if (isSsrfBlocked(url)) {
    return blocked(
      `URL blocked by SSRF guard: ${url}`,
      "hostname_or_scheme_denied",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return blocked(`Invalid URL: ${url}`, "invalid_url");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!hostAllowedBySuffix(hostname, allowedHostSuffixes)) {
    return blocked(
      `Hostname ${hostname} not in fetch.allowedHostSuffixes`,
      "allowlist_miss",
    );
  }
  return ok(hostname);
}

function pinLiteral(url: string, hostname: string): Result<ResolvedTarget> {
  if (isPrivateIp(hostname)) {
    return blocked(
      `Private IP literal blocked: ${hostname}`,
      "private_ip_literal",
    );
  }
  return ok({
    url,
    hostname,
    pinnedIp: hostname,
    publicAddresses: [hostname],
  });
}

function pinRecords(
  url: string,
  hostname: string,
  records: Awaited<ReturnType<DnsLookup>>,
): Result<ResolvedTarget> {
  if (records.length === 0) {
    return blocked(`DNS returned no addresses for ${hostname}`, "dns_empty");
  }
  const publicAddresses: string[] = [];
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      return blocked(
        `DNS for ${hostname} resolved to private address ${record.address}`,
        "dns_private",
      );
    }
    publicAddresses.push(record.address);
  }
  const pinnedIp =
    publicAddresses.find((a) => isIP(a) === IP_VERSION_4) ?? publicAddresses[0];
  if (pinnedIp === undefined) {
    return blocked(
      `DNS returned no public addresses for ${hostname}`,
      "dns_no_public_addresses",
    );
  }
  return ok({ url, hostname, pinnedIp, publicAddresses });
}

/**
 * Resolve hostname to public IPs only. Fails closed if any private address appears
 * (or DNS fails / empty). Prefer IPv4 for the pinned connect address.
 */
export async function resolvePublicAddresses(
  url: string,
  deps: { lookup?: DnsLookup; allowedHostSuffixes?: string[] } = {},
): Promise<Result<ResolvedTarget>> {
  const lookupFn = deps.lookup ?? systemLookup;
  const checked = checkHostname(url, deps.allowedHostSuffixes);
  if (!checked.ok) return checked;
  const hostname = checked.value;
  if (isIP(hostname)) return pinLiteral(url, hostname);

  try {
    const records = await lookupFn(hostname, { all: true, verbatim: true });
    return pinRecords(url, hostname, records);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return blocked(`DNS lookup failed for ${hostname}: ${msg}`, "dns_error");
  }
}

/**
 * Async safety check (hostname + DNS). Prefer resolvePublicAddresses + pinned connect.
 */
export async function assertUrlSafe(url: string): Promise<boolean> {
  const resolved = await resolvePublicAddresses(url);
  return resolved.ok;
}
