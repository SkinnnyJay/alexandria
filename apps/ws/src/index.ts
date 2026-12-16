/**
 * Alexandria WebSocket transport.
 *
 * Protocol: JSON messages { op, ...args } → { ok, result } | { ok: false, error, code? }.
 * `code` is the `ErrorCode` for use-case failures and absent for protocol errors.
 *
 * @packageDocumentation
 */
import { isMainModule } from "@alexandria/runtime";
import { startWsServer } from "./server.js";

export { assertWsBindingAllowed, isWsAuthorized } from "./auth.js";
export { attachWsHandlers } from "./connection.js";
export { handleWsMessage } from "./message-handler.js";

if (isMainModule(import.meta.url)) {
  await startWsServer();
}
