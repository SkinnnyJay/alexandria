#!/usr/bin/env node
/**
 * Alexandria TUI entrypoint.
 *
 * @packageDocumentation
 */
import React from "react";
import { render } from "ink";
import { resolve } from "node:path";
import { initLogger } from "@alexandria/observability";
import { tryLoadConfig, createDefaultConfig, loadEnv } from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  searchKnowledge,
  answerQuestion,
} from "@alexandria/application";
import { createContainer, withSession, isMainModule } from "@alexandria/runtime";
import { App } from "./app.js";

export { App } from "./app.js";

function resolveConfig(): AlexandriaConfig {
  const env = loadEnv();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ??
    createDefaultConfig(env.ALEX_VAULT ?? searchDir);
  if (env.ALEX_VAULT) {
    return {
      ...base,
      vault: { ...base.vault, path: resolve(env.ALEX_VAULT) },
    };
  }
  return base;
}

async function main(): Promise<void> {
  initLogger({ level: "warn", name: "alex-tui" });
  const config = resolveConfig();
  const container = await createContainer(config);

  const search = async (query: string) => {
    const result = await withSession(
      container.sessions,
      "tui",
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
    if (!result.ok) throw new Error(result.error.message);
    return result.value.hits;
  };

  const answer = async (question: string) => {
    const result = await withSession(
      container.sessions,
      "tui",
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
    if (!result.ok) throw new Error(result.error.message);
    return {
      answer: result.value.answer,
      citations: result.value.citations,
      mode: result.value.mode,
    };
  };

  render(<App search={search} answer={answer} />);
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
