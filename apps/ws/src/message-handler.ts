import { answerQuestion, searchKnowledge } from "@alexandria/application";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { withSession } from "@alexandria/runtime";
import type { AnswerMsg, SearchMsg, WsReply } from "./protocol.js";
import { ClientMsg } from "./protocol.js";

const TRANSPORT = "ws";

async function search(
  container: AlexandriaContainer,
  msg: SearchMsg,
): Promise<WsReply> {
  const r = await withSession(container.sessions, TRANSPORT, msg.op, msg, () =>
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

async function answer(
  container: AlexandriaContainer,
  msg: AnswerMsg,
): Promise<WsReply> {
  const r = await withSession(container.sessions, TRANSPORT, msg.op, msg, () =>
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

export async function handleWsMessage(
  container: AlexandriaContainer,
  raw: unknown,
): Promise<WsReply> {
  const parsed = ClientMsg.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.message };
  }
  const msg = parsed.data;
  return "query" in msg ? search(container, msg) : answer(container, msg);
}
