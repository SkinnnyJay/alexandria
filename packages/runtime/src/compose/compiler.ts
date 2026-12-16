import type { SpendLedger } from "@alexandria/adapter-llm";
import { createLlmPort } from "@alexandria/adapter-llm";
import type {
  CompilerPort,
  LlmPort,
  WorkflowRunStorePort,
} from "@alexandria/application";
import { LlmCompiler, OfflineCompiler } from "@alexandria/compiler";
import type { AlexandriaConfig } from "@alexandria/config";
import { isLlmEnabled } from "@alexandria/config";
import {
  DEFAULT_LLM_MAX_TOKENS,
  DEFAULT_LLM_TEMPERATURE,
} from "@alexandria/contracts";
import { meterUsage } from "../usage-context.js";
import { logger } from "./logger.js";

export interface CompilerSetup {
  compiler: CompilerPort;
  llm?: LlmPort;
}

function createLlmCompiler(
  config: AlexandriaConfig,
  llm: LlmPort,
  workflowRuns: WorkflowRunStorePort,
): LlmCompiler {
  return new LlmCompiler(
    (req) =>
      llm.complete({
        ...req,
        maxTokens: req.maxTokens ?? DEFAULT_LLM_MAX_TOKENS,
        temperature: req.temperature ?? DEFAULT_LLM_TEMPERATURE,
        messages: req.messages,
      }),
    config.llm.model,
    config.llm.budgetUsd,
    async (run) => {
      const saved = await workflowRuns.save(run);
      if (!saved.ok) {
        logger.warn(
          { runId: run.id, error: saved.error },
          "Failed to persist workflow run",
        );
      }
    },
  );
}

export function createCompiler(
  config: AlexandriaConfig,
  spendLedger: SpendLedger,
  workflowRuns: WorkflowRunStorePort,
): CompilerSetup {
  if (!isLlmEnabled(config)) {
    logger.debug("LLM disabled by config/policy — using OfflineCompiler");
    return { compiler: new OfflineCompiler() };
  }
  let llm: LlmPort | undefined;
  try {
    llm = meterUsage(createLlmPort(config.llm, spendLedger));
    const compiler = createLlmCompiler(config, llm, workflowRuns);
    logger.info(
      { provider: config.llm.provider, model: config.llm.model },
      "Using LlmCompiler",
    );
    return { compiler, llm };
  } catch {
    logger.warn("LlmCompiler unavailable — using OfflineCompiler");
    return {
      compiler: new OfflineCompiler(),
      ...(llm !== undefined ? { llm } : {}),
    };
  }
}
