/**
 * SSRF-safe implementation of NetworkFetcher port: scheme/IP/DNS blocks, redirect validation.
 *
 * @packageDocumentation
 */
export {
  isSsrfBlocked,
  assertUrlSafe,
  isPrivateIp,
  resolvePublicAddresses,
} from "./ssrf-guard.js";
export type { ResolvedTarget, DnsLookup } from "./ssrf-guard.js";
export { fetchText } from "./fetch-client.js";
export type { FetchTextResult, FetchTextOptions } from "./fetch-client.js";
