/**
 * Alexandria WebSocket transport — fifth thin transport (Sprint E5).
 * Protocol: JSON messages { op, ...args } → { ok, result } | { ok: false, error }.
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
import {
  searchKnowledge,
  answerQuestion,
} from "@alexandria/application";
import { createContainer, withSession, isMainModule } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";

const logger = createLogger("ws");

const SearchMsg = z.object({
  op: z.literal("search"),
  query: z.string().min(1),
  topK: z.number().int().positive().optional(),
});

const AnswerMsg = z.object({
  op: z.literal("answer"),
  question: z.string().min(1),
});

const ClientMsg = z.discriminatedUnion("op", [SearchMsg, AnswerMsg]);

export async function handleWsMessage(
  container: AlexandriaContainer,
  raw: unknown,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const parsed = ClientMsg.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.message };
  }

  const msg = parsed.data;
  if (msg.op === "search") {
    const r = await withSession(
      container.sessions,
      "ws",
      "search",
      msg,
      () =>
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
    if (!r.ok) return { ok: false, error: r.error.message };
    return { ok: true, result: r.value };
  }

  const r = await withSession(
    container.sessions,
    "ws",
    "answer",
    msg,
    () =>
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
  if (!r.ok) return { ok: false, error: r.error.message };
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
  const container = await createContainer(config);
  const port = env.PORT;
  const wss = new WebSocketServer({ host: env.HOST, port });
  attachWsHandlers(wss, container);
  logger.info({ host: env.HOST, port }, "Alexandria WS listening");
}
