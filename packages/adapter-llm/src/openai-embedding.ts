/**
 * OpenAI embedding adapter (text-embedding-3-* family).
 *
 * Requires OPENAI_API_KEY. Dimensions must match the vector index (rebuild after change).
 *
 * @packageDocumentation
 */
import { createOpenAI } from "@ai-sdk/openai";
import { embedMany } from "ai";
import { ok, err, appError } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { EmbeddingPort, EmbeddingBatch } from "@alexandria/application";

export interface OpenAiEmbeddingOptions {
  model: string;
  dimensions: number;
  /** Optional OpenAI-compatible base URL */
  baseUrl?: string;
}

/**
 * Create an EmbeddingPort backed by OpenAI embeddings API.
 */
export function createOpenAiEmbedding(
  options: OpenAiEmbeddingOptions,
): EmbeddingPort {
  const { model, dimensions } = options;
  const openai =
    options.baseUrl !== undefined
      ? createOpenAI({ baseURL: options.baseUrl })
      : createOpenAI();

  return {
    dimensions,
    model,
    algorithm: "openai",
    async embed(texts: string[]): Promise<Result<EmbeddingBatch>> {
      if (texts.length === 0) return ok({ vectors: [] });
      try {
        const result = await embedMany({
          model: openai.embedding(model),
          values: texts,
        });
        const vectors = result.embeddings.map((v) => {
          if (v.length === dimensions) return [...v];
          // Truncate or pad to configured dimensions (text-embedding-3 supports dim param,
          // but some providers return full size — normalize here).
          if (v.length > dimensions) return [...v].slice(0, dimensions);
          return [...v, ...new Array(dimensions - v.length).fill(0)];
        });
        // Reported by the provider, not estimated from input length.
        const tokens = result.usage?.tokens;
        return ok({
          vectors,
          ...(typeof tokens === "number" && Number.isFinite(tokens)
            ? { tokens }
            : {}),
        });
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        return err(
          appError("LLM_GENERATION_FAILED", `OpenAI embedding failed: ${msg}`),
        );
      }
    },
  };
}
