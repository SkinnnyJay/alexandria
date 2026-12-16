import type { SpendLedger } from "@alexandria/adapter-llm";
import { createEmbeddingPort } from "@alexandria/adapter-llm";
import { Fts5SearchIndex } from "@alexandria/adapter-sqlite";
import type { AlexandriaConfig } from "@alexandria/config";
import { meterEmbedding } from "../usage-context.js";
import type { Stores } from "./stores.js";

export function createSearchIndex(
  config: AlexandriaConfig,
  db: Stores["db"],
  spendLedger: SpendLedger,
): Fts5SearchIndex {
  if (!config.search.enableVector) return new Fts5SearchIndex(db);
  const { embeddingCostPerMillionTokens } = config.search;
  const embedder = meterEmbedding(createEmbeddingPort(config.search), {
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
