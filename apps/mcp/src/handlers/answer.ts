import { answerQuestion } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import { errorContent, jsonResult } from "../results.js";
import { AnswerInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

export async function handleAnswer({ container, name, rawArgs }: ToolCall) {
  const input = AnswerInput.parse(rawArgs);
  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    answerQuestion(
      input.question,
      {
        search: container.search,
        ...(container.llm !== undefined ? { llm: container.llm } : {}),
      },
      {
        topK: input.topK ?? container.config.search.defaultTopK,
        vectorWeight: container.config.search.defaultVectorWeight,
      },
      { model: container.config.llm.model },
    ),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({
    answer: r.value.answer,
    citations: r.value.citations,
    mode: r.value.mode,
  });
}
