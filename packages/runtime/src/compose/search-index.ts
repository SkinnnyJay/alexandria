import type { SpendLedger } from "@alexandria/adapter-llm";
import { createEmbeddingPort } from "@alexandria/adapter-llm";
import { Fts5SearchIndex } from "@alexandria/adapter-sqlite";
import type { AlexandriaConfig } from "@alexandria/config";
import { EmbeddingProvider, PolicyLevel } from "@alexandria/config";
import { meterEmbedding } from "../usage-context.js";
import { logger } from "./logger.js";
import type { Stores } from "./stores.js";

export function createSearchIndex(
  config: AlexandriaConfig,
  db: Stores["db"],
  spendLedger: SpendLedger,
): Fts5SearchIndex {
  if (!config.search.enableVector) return new Fts5SearchIndex(db);
  const { embeddingCostPerMillionTokens } = config.search;
  let search = config.search;
  // offline promises that no text leaves the machine; hash embeddings are local.
  if (
    config.policyLevel === PolicyLevel.enum.offline &&
    search.embeddingProvider !== EmbeddingProvider.enum.hash
  ) {
    logger.warn(
      { provider: search.embeddingProvider },
      "policyLevel is offline: using local hash embeddings instead of " +
        `${search.embeddingProvider}. Rebuild the index to apply them.`,
    );
    search = { ...search, embeddingProvider: EmbeddingProvider.enum.hash };
  } else if (
    config.llm.budgetUsd > 0 &&
    search.embeddingProvider !== EmbeddingProvider.enum.hash &&
    embeddingCostPerMillionTokens === undefined
  ) {
    logger.warn(
      "llm.budgetUsd is set but search.embeddingCostPerMillionTokens is not, " +
        "so embedding spend is not charged against the budget.",
    );
  }
  const embedder = meterEmbedding(createEmbeddingPort(search), {
    ledger: spendLedger,
    ...(embeddingCostPerMillionTokens !== undefined
      ? { costPerMillionTokens: embeddingCostPerMillionTokens }
      : {}),
  });
  return new Fts5SearchIndex(db, {
    enableVector: true,
    embedder,
    dimensions: embedder.dimensions,
  });
}
