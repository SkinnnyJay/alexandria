/**
 * Embedding quality eval harness (Sprint E2) — compares hash baseline metrics.
 * Run via: node --import tsx packages/evaluation/src/embedding-quality.ts
 * or import buildEmbeddingQualitySuite from @alexandria/evaluation.
 *
 * @packageDocumentation
 */
import type { EvalSuiteDefinition } from "./harness.js";
import type { RetrievalQuery, RetrievalResult } from "@alexandria/contracts";
import type { RetrievalEvalCase } from "./retrieval-eval.js";
import { buildRetrievalEvalSuite } from "./retrieval-eval.js";

/**
 * Build a retrieval eval suite suitable for comparing embedding providers.
 * Callers supply searchFn wired to hash or openai hybrid search.
 */
export function buildEmbeddingQualitySuite(
  cases: RetrievalEvalCase[],
  searchFn: (query: RetrievalQuery) => Promise<RetrievalResult>,
  _label: string,
): EvalSuiteDefinition<RetrievalEvalCase, RetrievalResult> {
  return buildRetrievalEvalSuite(cases, searchFn, {
    topK: 8,
    thresholds: { mrr: 0.05, recallAtK: 0.1 },
  });
}

/** Recommended defaults after A2 factory (document in README). */
export const EMBEDDING_QUALITY_DEFAULTS = {
  hashDimensions: 384,
  openaiModel: "text-embedding-3-small",
  openaiDimensions: 1536,
  note: "Rebuild index after provider/model/dim change via index:rebuild",
} as const;
