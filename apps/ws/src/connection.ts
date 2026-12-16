import { MAX_WS_INFLIGHT_PER_SOCKET } from "@alexandria/contracts";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { WebSocket, WebSocketServer } from "ws";
import { logger } from "./logger.js";
import { handleWsMessage } from "./message-handler.js";

function safeSend(socket: WebSocket, payload: unknown): void {
  if (socket.readyState !== socket.OPEN) return;
  try {
    socket.send(JSON.stringify(payload));
  } catch (error) {
    // Must not throw: inside a fulfillment handler it would become an unhandled rejection.
    const message = error instanceof Error ? error.message : String(error);
    logger.warn({ err: message }, "failed to write websocket reply");
  }
}

function refuse(socket: WebSocket, error: string): void {
  safeSend(socket, { ok: false, error });
}

function reply(
  socket: WebSocket,
  container: AlexandriaContainer,
  raw: unknown,
): Promise<void> {
  return handleWsMessage(container, raw).then(
    (result) => safeSend(socket, result),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ err: message }, "unhandled failure in ws handler");
      refuse(socket, "Internal error");
    },
  );
}

function serve(socket: WebSocket, container: AlexandriaContainer): void {
  // An `error` event with no listener would exit the process.
  socket.on("error", (error: Error) => {
    logger.warn({ err: error.message }, "socket error");
  });

  let inFlight = 0;
  socket.on("message", (data) => {
    if (inFlight >= MAX_WS_INFLIGHT_PER_SOCKET) {
      refuse(
        socket,
        `Too many requests in flight (limit ${MAX_WS_INFLIGHT_PER_SOCKET})`,
      );
      return;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(String(data));
    } catch {
      refuse(socket, "Invalid JSON");
      return;
    }
    inFlight++;
    void reply(socket, container, raw).finally(() => {
      inFlight--;
    });
  });
}

export function attachWsHandlers(
  wss: WebSocketServer,
  container: AlexandriaContainer,
): void {
  wss.on("connection", (socket: WebSocket) => serve(socket, container));
}
