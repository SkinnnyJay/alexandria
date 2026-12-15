/**
 * Alexandria WebSocket transport.
 *
 * Protocol: JSON messages { op, ...args } → { ok, result } | { ok: false, error, code? }.
 * `code` is the `ErrorCode` for use-case failures and absent for protocol errors.
 *
 * @packageDocumentation
 */
import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";
import { z } from "zod";
import { initLogger, createLogger } from "@alexandria/observability";
import {
  requireConfig,
  loadEnv,
  assertLlmKeysPresent,
} from "@alexandria/config";
import type { Env } from "@alexandria/config";
import { searchKnowledge, answerQuestion } from "@alexandria/application";
import type { ErrorCode } from "@alexandria/errors";
import {
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
  MAX_WS_PAYLOAD_BYTES,
  MAX_WS_INFLIGHT_PER_SOCKET,
} from "@alexandria/contracts";
import {
  createContainer,
  withSession,
  isMainModule,
  registerGracefulShutdown,
  assertBindingAllowed,
  isBearerAuthorized,
} from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";

const logger = createLogger("ws");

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

const SearchMsg = z.object({
  op: z.literal("search"),
  query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  topK: z.number().int().positive().max(MAX_SEARCH_TOP_K).optional(),
});

const AnswerMsg = z.object({
  op: z.literal("answer"),
  question: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
});

const ClientMsg = z.discriminatedUnion("op", [SearchMsg, AnswerMsg]);

/** Every op this socket accepts — read by the transport-parity check. */
export const WS_OPS: readonly string[] = ClientMsg.options.map(
  (o) => o.shape.op.value,
);

export async function handleWsMessage(
  container: AlexandriaContainer,
  raw: unknown,
): Promise<
  { ok: true; result: unknown } | { ok: false; error: string; code?: ErrorCode }
> {
  const parsed = ClientMsg.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.message };
  }

  const msg = parsed.data;
  if (msg.op === "search") {
    const r = await withSession(container.sessions, "ws", "search", msg, () =>
      searchKnowledge(
        {
          query: msg.query,
          topK: msg.topK ?? container.config.search.defaultTopK,
          vectorWeight: container.config.search.defaultVectorWeight,
          minScore: 0,
        },
        { search: container.search },
      ),
    );
    if (!r.ok) return { ok: false, error: r.error.message, code: r.error.code };
    return { ok: true, result: r.value };
  }

  const r = await withSession(container.sessions, "ws", "answer", msg, () =>
    answerQuestion(
      msg.question,
      {
        search: container.search,
        ...(container.llm !== undefined ? { llm: container.llm } : {}),
      },
      {
        topK: container.config.search.defaultTopK,
        vectorWeight: container.config.search.defaultVectorWeight,
      },
      { model: container.config.llm.model },
    ),
  );
  if (!r.ok) return { ok: false, error: r.error.message, code: r.error.code };
  return {
    ok: true,
    result: {
      answer: r.value.answer,
      citations: r.value.citations,
      mode: r.value.mode,
    },
  };
}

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

export function attachWsHandlers(
  wss: WebSocketServer,
  container: AlexandriaContainer,
): void {
  wss.on("connection", (socket: WebSocket) => {
    // An `error` event with no listener would exit the process.
    socket.on("error", (error: Error) => {
      logger.warn({ err: error.message }, "socket error");
    });

    let inFlight = 0;

    socket.on("message", (data) => {
      if (inFlight >= MAX_WS_INFLIGHT_PER_SOCKET) {
        safeSend(socket, {
          ok: false,
          error: `Too many requests in flight (limit ${MAX_WS_INFLIGHT_PER_SOCKET})`,
        });
        return;
      }

      let raw: unknown;
      try {
        raw = JSON.parse(String(data));
      } catch {
        safeSend(socket, { ok: false, error: "Invalid JSON" });
        return;
      }

      inFlight++;
      void handleWsMessage(container, raw)
        .then(
          (result) => safeSend(socket, result),
          (error: unknown) => {
            const message =
              error instanceof Error ? error.message : String(error);
            logger.error({ err: message }, "unhandled failure in ws handler");
            safeSend(socket, { ok: false, error: "Internal error" });
          },
        )
        .finally(() => {
          inFlight--;
        });
    });
  });
}

if (isMainModule(import.meta.url)) {
  initLogger({ level: "info", name: "alex-ws" });
  const env = loadEnv();
  let config;
  try {
    config = requireConfig();
    assertLlmKeysPresent(config, env);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ err: msg }, "Failed to load config (WS is fail-closed)");
    process.exit(1);
  }
  initLogger({ level: config.logLevel });
  // Validate the bind before the container opens SQLite and the vault.
  const port = env.PORT;
  try {
    assertWsBindingAllowed(env);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ host: env.HOST }, msg);
    process.exit(1);
  }
  const container = await createContainer(config);
  const apiToken = env.ALEX_API_TOKEN;
  const wss = new WebSocketServer({
    host: env.HOST,
    port,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    ...(apiToken !== undefined
      ? {
          verifyClient: (info, done) =>
            done(
              isWsAuthorized(info.req.headers.authorization, apiToken),
              401,
              "Unauthorized",
            ),
        }
      : {}),
  });
  attachWsHandlers(wss, container);
  logger.info({ host: env.HOST, port }, "Alexandria WS listening");
  registerGracefulShutdown(
    async (signal) => {
      logger.info({ signal }, "Shutting down Alexandria WS");
      await new Promise<void>((resolve, reject) => {
        wss.close((error) => (error ? reject(error) : resolve()));
      });
      await container.close();
    },
    {
      onError: (error, signal) => {
        logger.error({ err: error, signal }, "WS shutdown failed");
        process.exitCode = 1;
      },
    },
  );
}
