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
import {
  tryLoadConfig,
  createDefaultConfig,
  loadEnv,
  assertLlmKeysPresent,
} from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { searchKnowledge, answerQuestion } from "@alexandria/application";
import {
  createContainer,
  withSession,
  isMainModule,
} from "@alexandria/runtime";
import type { AppError } from "@alexandria/errors";
import { App } from "./app.js";

/**
 * The Ink callbacks are promise-based, so a failure has to be thrown — but
 * flattening to `error.message` loses the code, and the code is the only part
 * that tells the reader whether to retry or fix their config.
 */
function appErrorToThrown(error: AppError): Error {
  return new Error(`[${error.code}] ${error.message}`);
}

export { App } from "./app.js";

function resolveConfig(): AlexandriaConfig {
  const env = loadEnv();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ??
    createDefaultConfig(env.ALEX_VAULT ?? searchDir);
  const config = env.ALEX_VAULT
    ? { ...base, vault: { ...base.vault, path: resolve(env.ALEX_VAULT) } }
    : base;
  // Fail closed on a missing provider key, matching the other transports.
  assertLlmKeysPresent(config, env);
  return config;
}

async function main(): Promise<void> {
  // "warn" until config is read: the TUI owns the terminal, so anything
  // chattier than a warning would corrupt the rendering before Ink starts.
  initLogger({ level: "warn", name: "alex-tui" });
  const config = resolveConfig();
  initLogger({ level: config.logLevel });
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
    if (!result.ok) throw appErrorToThrown(result.error);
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
    if (!result.ok) throw appErrorToThrown(result.error);
    return {
      answer: result.value.answer,
      citations: result.value.citations,
      mode: result.value.mode,
    };
  };

  const tui = render(<App search={search} answer={answer} />);
  try {
    await tui.waitUntilExit();
  } finally {
    tui.cleanup();
    await container.close();
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
