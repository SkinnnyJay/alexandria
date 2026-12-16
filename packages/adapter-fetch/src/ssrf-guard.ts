/**
 * SSRF protection: hostname deny lists, private-IP blocking, and DNS checks.
 * Callers should connect to a pinned public IP (see resolvePublicAddresses)
 * to prevent DNS rebinding between check and connect.
 *
 * @packageDocumentation
 */
import { lookup as defaultLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { Result } from "@alexandria/errors";
import { err, ok, appError, ErrorCode } from "@alexandria/errors";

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

// IPv6 is allowed by range, not denied by prefix: global unicast, minus the
// documentation and tunnelling blocks that can carry a private IPv4 address.
const GLOBAL_IPV6 = new BlockList();
GLOBAL_IPV6.addSubnet("2000::", 3, "ipv6");
const SPECIAL_IPV6 = new BlockList();
SPECIAL_IPV6.addSubnet("2001::", 32, "ipv6"); // Teredo
SPECIAL_IPV6.addSubnet("2001:db8::", 32, "ipv6");
SPECIAL_IPV6.addSubnet("2002::", 16, "ipv6"); // 6to4

// IPv4 carried in an IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96) address.
function embeddedIpv4(ip: string): string | undefined {
  const m = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (m) {
    const [, highHex, lowHex] = m;
    if (highHex === undefined || lowHex === undefined) return undefined;
    const hi = parseInt(highHex, 16);
    const lo = parseInt(lowHex, 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  const dotted = /^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  return dotted?.[1];
}

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (PRIVATE_IP_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return true;
  }
  if (isIP(normalized) !== 6) return false;
  const embedded = embeddedIpv4(normalized);
  if (embedded !== undefined) return isPrivateIp(embedded);
  return (
    !GLOBAL_IPV6.check(normalized, "ipv6") ||
    SPECIAL_IPV6.check(normalized, "ipv6")
  );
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

  if (protocol !== "http:" && protocol !== "https:") {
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

/**
 * Resolve hostname to public IPs only. Fails closed if any private address appears
 * (or DNS fails / empty). Prefer IPv4 for the pinned connect address.
 */
export async function resolvePublicAddresses(
  url: string,
  deps: { lookup?: DnsLookup; allowedHostSuffixes?: string[] } = {},
): Promise<Result<ResolvedTarget>> {
  const lookupFn: DnsLookup =
    deps.lookup ??
    (async (hostname, options) => {
      const records = await defaultLookup(hostname, options);
      return Array.isArray(records) ? records : [records];
    });

  if (isSsrfBlocked(url)) {
    return err(
      appError(
        ErrorCode.enum.NETWORK_SSRF_BLOCKED,
        `URL blocked by SSRF guard: ${url}`,
        {
          reason: "hostname_or_scheme_denied",
        },
      ),
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return err(
      appError(ErrorCode.enum.NETWORK_SSRF_BLOCKED, `Invalid URL: ${url}`, {
        reason: "invalid_url",
      }),
    );
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "");

  if (!hostAllowedBySuffix(hostname, deps.allowedHostSuffixes)) {
    return err(
      appError(
        ErrorCode.enum.NETWORK_SSRF_BLOCKED,
        `Hostname ${hostname} not in fetch.allowedHostSuffixes`,
        { reason: "allowlist_miss" },
      ),
    );
  }

  if (isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      return err(
        appError(
          ErrorCode.enum.NETWORK_SSRF_BLOCKED,
          `Private IP literal blocked: ${hostname}`,
          {
            reason: "private_ip_literal",
          },
        ),
      );
    }
    return ok({
      url,
      hostname,
      pinnedIp: hostname,
      publicAddresses: [hostname],
    });
  }

  try {
    const records = await lookupFn(hostname, { all: true, verbatim: true });
    if (records.length === 0) {
      return err(
        appError(
          ErrorCode.enum.NETWORK_SSRF_BLOCKED,
          `DNS returned no addresses for ${hostname}`,
          {
            reason: "dns_empty",
          },
        ),
      );
    }

    const publicAddresses: string[] = [];
    for (const record of records) {
      if (isPrivateIp(record.address)) {
        return err(
          appError(
            ErrorCode.enum.NETWORK_SSRF_BLOCKED,
            `DNS for ${hostname} resolved to private address ${record.address}`,
            { reason: "dns_private" },
          ),
        );
      }
      publicAddresses.push(record.address);
    }

    const pinnedIp =
      publicAddresses.find((a) => isIP(a) === 4) ?? publicAddresses[0];
    if (pinnedIp === undefined) {
      return err(
        appError(
          ErrorCode.enum.NETWORK_SSRF_BLOCKED,
          `DNS returned no public addresses for ${hostname}`,
          {
            reason: "dns_no_public_addresses",
          },
        ),
      );
    }

    return ok({ url, hostname, pinnedIp, publicAddresses });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(
      appError(
        ErrorCode.enum.NETWORK_SSRF_BLOCKED,
        `DNS lookup failed for ${hostname}: ${msg}`,
        {
          reason: "dns_error",
        },
      ),
    );
  }
}

/**
 * Async safety check (hostname + DNS). Prefer resolvePublicAddresses + pinned connect.
 */
export async function assertUrlSafe(url: string): Promise<boolean> {
  const resolved = await resolvePublicAddresses(url);
  return resolved.ok;
}
