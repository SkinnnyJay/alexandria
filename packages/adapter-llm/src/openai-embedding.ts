/**
 * OpenAI embedding adapter (text-embedding-3-* family).
 *
 * Requires OPENAI_API_KEY. Dimensions must match the vector index (rebuild after change).
 *
 * @packageDocumentation
 */
import { createOpenAI } from "@ai-sdk/openai";
import { EmbeddingProvider } from "@alexandria/config";
import { DEFAULT_LLM_CALL_TIMEOUT_MS } from "@alexandria/domain";
import { embedMany } from "ai";
import { ok, err, appError, ErrorCode, errorMessage } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { EmbeddingPort, EmbeddingBatch } from "@alexandria/application";

export interface OpenAiEmbeddingOptions {
  model: string;
  dimensions: number;
  /** Optional OpenAI-compatible base URL */
  baseUrl?: string;
  /** Deadline for one embedding call. Defaults to DEFAULT_LLM_CALL_TIMEOUT_MS. */
  timeoutMs?: number;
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
    algorithm: EmbeddingProvider.enum.openai,
    async embed(texts: string[]): Promise<Result<EmbeddingBatch>> {
      if (texts.length === 0) return ok({ vectors: [] });
      try {
        const result = await embedMany({
          model: openai.embedding(model),
          values: texts,
          abortSignal: AbortSignal.timeout(
            options.timeoutMs ?? DEFAULT_LLM_CALL_TIMEOUT_MS,
          ),
        });
        const vectors = result.embeddings.map((v) => {
          if (v.length === dimensions) return [...v];
          // Some providers ignore the dimensions parameter.
          if (v.length > dimensions) return [...v].slice(0, dimensions);
          return [...v, ...new Array(dimensions - v.length).fill(0)];
        });
        const tokens = result.usage?.tokens;
        return ok({
          vectors,
          ...(typeof tokens === "number" && Number.isFinite(tokens)
            ? { tokens }
            : {}),
        });
      } catch (e: unknown) {
        const msg = errorMessage(e);
        return err(
          appError(
            ErrorCode.enum.LLM_GENERATION_FAILED,
            `OpenAI embedding failed: ${msg}`,
          ),
        );
      }
    },
  };
}
