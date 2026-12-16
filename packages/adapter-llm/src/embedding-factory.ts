/**
 * EmbeddingPort factory from search config.
 *
 * @packageDocumentation
 */
import type { AlexandriaConfig } from "@alexandria/config";
import { EmbeddingProvider } from "@alexandria/config";
import type { EmbeddingPort } from "@alexandria/application";
import { DEFAULT_HASH_EMBEDDING_DIMENSIONS } from "@alexandria/domain";
import { createHashEmbedding } from "./hash-embedding.js";
import { createOpenAiEmbedding } from "./openai-embedding.js";

/**
 * Create an EmbeddingPort from Alexandria search config.
 * - hash: offline deterministic (default)
 * - openai: requires OPENAI_API_KEY; rebuild index after provider/dim change
 */
export function createEmbeddingPort(
  search: AlexandriaConfig["search"],
): EmbeddingPort {
  const dimensions = search.embeddingDimensions;
  switch (search.embeddingProvider) {
    case EmbeddingProvider.enum.hash:
      return createHashEmbedding(
        dimensions > 0 ? dimensions : DEFAULT_HASH_EMBEDDING_DIMENSIONS,
      );
    case EmbeddingProvider.enum.openai:
      return createOpenAiEmbedding({
        model: search.embeddingModel,
        dimensions,
      });
    default: {
      const _exhaustive: never = search.embeddingProvider;
      throw new Error(`Unknown embedding provider: ${_exhaustive as string}`);
    }
  }
}
