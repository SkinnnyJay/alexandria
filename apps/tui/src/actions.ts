import { answerQuestion, searchKnowledge } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import type { AppError } from "@alexandria/errors";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { withSession } from "@alexandria/runtime";
import type { AppProps } from "./use-session.js";

const TRANSPORT = "tui";

function appErrorToThrown(error: AppError): Error {
  return new Error(`[${error.code}] ${error.message}`);
}

function createSearch(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
): AppProps["search"] {
  return async (query) => {
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "search",
      { query },
      () =>
        searchKnowledge(
          {
            query,
            topK: config.search.defaultTopK,
            vectorWeight: config.search.defaultVectorWeight,
            minScore: 0,
          },
          { search: container.search },
        ),
    );
    if (!result.ok) throw appErrorToThrown(result.error);
    return result.value.hits;
  };
}

function createAnswer(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
): AppProps["answer"] {
  return async (question) => {
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "answer",
      { question },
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
    if (!result.ok) throw appErrorToThrown(result.error);
    return {
      answer: result.value.answer,
      citations: result.value.citations,
      mode: result.value.mode,
    };
  };
}

export function createActions(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
): AppProps {
  return {
    search: createSearch(container, config),
    answer: createAnswer(container, config),
  };
}
