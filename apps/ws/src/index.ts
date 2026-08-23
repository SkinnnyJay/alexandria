/**
 * Alexandria WebSocket transport — fifth thin transport (Sprint E5).
 * Protocol: JSON messages { op, ...args } → { ok, result } | { ok: false, error, code? }.
 * `code` is the `ErrorCode` when the failure came from a use case, so a client
 * can tell a policy denial from an internal fault; it is absent for protocol
 * errors (bad JSON, schema violations) that never reached one.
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

export function attachWsHandlers(
  wss: WebSocketServer,
  container: AlexandriaContainer,
): void {
  wss.on("connection", (socket: WebSocket) => {
    socket.on("message", (data) => {
      void (async () => {
        let raw: unknown;
        try {
          raw = JSON.parse(String(data));
        } catch {
          socket.send(JSON.stringify({ ok: false, error: "Invalid JSON" }));
          return;
        }
        const result = await handleWsMessage(container, raw);
        socket.send(JSON.stringify(result));
      })();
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
  // See apps/mcp/src/index.ts: applies `logLevel` from the loaded config.
  initLogger({ level: config.logLevel });
  // Validate the bind BEFORE allocating anything. Building the container first
  // opens SQLite and the vault, and this exit path never calls container.close().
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
