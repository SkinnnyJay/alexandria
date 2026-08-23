/**
 * Deterministic bag-of-hashed-tokens embeddings (no API).
 *
 * Default dimensions are 384 for offline/tests. OpenAI text-embedding-3-small
 * would typically use 1536 — swap embedders, do not mix dimensions in one index.
 *
 * @packageDocumentation
 */
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import type { EmbeddingBatch } from "@alexandria/application";
import type { EmbeddingPort } from "@alexandria/application";
import { DEFAULT_HASH_EMBEDDING_DIMENSIONS } from "@alexandria/domain";

/**
 * FNV-1a 32-bit hash of a token.
 */
function fnv1a(token: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function tokenize(text: string): string[] {
  // Unicode-aware: letters/numbers from any script (avoids all-zero CJK vectors).
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

function embedOne(text: string, dimensions: number): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  for (const token of tokenize(text)) {
    const h = fnv1a(token);
    const idx = h % dimensions;
    // Use a bit of the hash as sign (hashing trick)
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign;
  }

  let sumSq = 0;
  for (const x of vec) sumSq += x * x;
  const norm = Math.sqrt(sumSq);
  if (norm === 0) return vec;
  return vec.map((x) => x / norm);
}

/**
 * Create a deterministic EmbeddingPort suitable for tests and offline hybrid search.
 */
export function createHashEmbedding(
  dimensions: number = DEFAULT_HASH_EMBEDDING_DIMENSIONS,
): EmbeddingPort {
  return {
    dimensions,
    model: "hash-embedding",
    algorithm: "hash-fnv1a",
    // No `tokens`: hashing is local and free, so there is nothing to charge.
    async embed(texts: string[]): Promise<Result<EmbeddingBatch>> {
      return ok({ vectors: texts.map((t) => embedOne(t, dimensions)) });
    },
  };
}
