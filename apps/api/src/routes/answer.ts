import { answerQuestion } from "@alexandria/application";
import { ErrorCode } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { Context } from "hono";
import { failure, readJson, refuse, TRANSPORT } from "../http.js";
import type { RouteContext } from "../route-context.js";

export function answerHandler({ container, config }: RouteContext) {
  return async (c: Context) => {
    const body = await readJson<{ question?: string }>(c);
    if (body === undefined) {
      return refuse(c, ErrorCode.enum.VALIDATION_FAILED, "Invalid JSON body");
    }
    if (!body.question || typeof body.question !== "string") {
      return refuse(
        c,
        ErrorCode.enum.VALIDATION_FAILED,
        "question is required",
      );
    }
    const question = body.question;
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "POST /answer",
      body,
      () =>
        answerQuestion(
          question,
          {
            search: container.search,
            ...(container.llm !== undefined ? { llm: container.llm } : {}),
          },
          {
            topK: config.search.defaultTopK,
            vectorWeight: config.search.defaultVectorWeight,
          },
          { model: config.llm.model },
        ),
    );
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value);
  };
}
