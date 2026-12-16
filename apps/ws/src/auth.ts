import type { Env } from "@alexandria/config";
import { assertBindingAllowed, isBearerAuthorized } from "@alexandria/runtime";

/** Thin alias over the shared transport guard, kept for the WS entrypoint. */
export function assertWsBindingAllowed(env: Env): void {
  assertBindingAllowed(env, "WebSocket");
}

/** Thin alias over the shared constant-time bearer check. */
export function isWsAuthorized(
  authorization: string | undefined,
  apiToken: string,
): boolean {
  return isBearerAuthorized(authorization, apiToken);
}
