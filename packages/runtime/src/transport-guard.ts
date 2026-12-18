/**
 * Shared network-exposure guards for the HTTP and WebSocket transports.
 *
 * These live in the composition root rather than in an app because
 * `.dependency-cruiser.mjs` forbids app→app imports, and duplicating a
 * constant-time credential comparison across two transports is exactly the kind
 * of drift that produces one hardened door and one unlocked one.
 *
 * @packageDocumentation
 */
import { timingSafeEqual } from "node:crypto";

/** Hosts that are only reachable from the machine itself. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "127.0.0.1",
  "::1",
  "localhost",
]);

/** Shown with a 403 so a refused browser or cross-host client knows the fix. */
export const TOKEN_REQUIRED_HINT =
  "Browser and cross-host requests need an API token: start the server with " +
  "ALEX_API_TOKEN=<secret> and send `Authorization: Bearer <secret>` (see docs/transports.md#api-token)";

/** Shown with a 401 when a token is configured but the request lacks it. */
export const BAD_TOKEN_HINT =
  "Unauthorized: send `Authorization: Bearer <token>` with the server's ALEX_API_TOKEN";

export interface BindingEnv {
  HOST: string;
  ALEX_ALLOW_REMOTE?: boolean | undefined;
  ALEX_API_TOKEN?: string | undefined;
}

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host);
}

/**
 * Fail closed on a network-exposed bind that has no credential.
 *
 * Throws rather than returning a `Result` because there is exactly one correct
 * response at an entrypoint: log and exit non-zero before any resource is
 * allocated. Call this *before* `createContainer` — otherwise a rejected bind
 * still opens SQLite and the vault, and the exit path never closes them.
 */
export function assertBindingAllowed(env: BindingEnv, transport: string): void {
  if (isLoopbackHost(env.HOST)) return;
  if (env.ALEX_ALLOW_REMOTE === true && env.ALEX_API_TOKEN !== undefined)
    return;
  throw new Error(
    `Non-loopback bind (${env.HOST}) for ${transport} requires ` +
      `ALEX_ALLOW_REMOTE=1 and ALEX_API_TOKEN`,
  );
}

/**
 * Constant-time `Authorization: Bearer <token>` comparison.
 *
 * Length is compared first because `timingSafeEqual` throws on a length
 * mismatch; that check leaks only the length of the supplied header, which is
 * attacker-controlled anyway.
 */
export function isBearerAuthorized(
  authorization: string | undefined,
  apiToken: string,
): boolean {
  if (authorization === undefined) return false;
  const provided = Buffer.from(authorization);
  const expected = Buffer.from(`Bearer ${apiToken}`);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

/**
 * Whether an unauthenticated request could have come from a web page rather
 * than a local client. A browser always sends `Origin` on a cross-site POST or
 * WebSocket upgrade, and a DNS-rebinding page carries a foreign `Host`; curl,
 * the CLI and other local tools send neither. Only meaningful when no token is
 * configured: a bearer token already forces a CORS preflight.
 */
export function isLoopbackOnlyRequest(headers: {
  origin?: string | undefined;
  host?: string | undefined;
}): boolean {
  if (headers.origin !== undefined) return false;
  if (headers.host === undefined) return true;
  const host = headers.host.replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1");
  return isLoopbackHost(host);
}
