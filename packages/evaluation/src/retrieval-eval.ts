/**
 * Retrieval eval suite: precision@k, recall@k, MRR for search queries.
 *
 * @packageDocumentation
 */
import { DEFAULT_SEARCH_TOP_K } from "@alexandria/domain";
import type { EvalSuiteDefinition } from "./harness.js";
import type { RetrievalQuery, RetrievalResult } from "@alexandria/contracts";

export interface RetrievalEvalCase {
  query: string;
  /** Vault paths of pages considered relevant */
  relevantPaths: string[];
}

/** Precision@k: fraction of top-k results that are relevant */
function precisionAtK(
  hits: string[],
  relevant: Set<string>,
  k: number,
): number {
  const topK = hits.slice(0, k);
  const relevantHits = topK.filter((h) => relevant.has(h)).length;
  return k > 0 ? relevantHits / k : 0;
}

/** Recall@k: fraction of relevant docs found in top-k */
function recallAtK(hits: string[], relevant: Set<string>, k: number): number {
  const topK = hits.slice(0, k);
  const found = topK.filter((h) => relevant.has(h)).length;
  return relevant.size > 0 ? found / relevant.size : 0;
}

/** Mean Reciprocal Rank */
function mrr(hits: string[], relevant: Set<string>): number {
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    if (hit !== undefined && relevant.has(hit)) {
      return 1 / (i + 1);
    }
  }
  return 0;
}

export function buildRetrievalEvalSuite(
  cases: RetrievalEvalCase[],
  searchFn: (query: RetrievalQuery) => Promise<RetrievalResult>,
  options: {
    topK?: number;
    thresholds?: { precisionAtK?: number; recallAtK?: number; mrr?: number };
  } = {},
): EvalSuiteDefinition<RetrievalEvalCase, RetrievalResult> {
  const k = options.topK ?? DEFAULT_SEARCH_TOP_K;
  const thresholds = options.thresholds ?? {};

  return {
    name: `retrieval-eval-k${k}`,
    suite: "retrieval",
    label: `Retrieval precision@${k} / recall@${k} / MRR`,
    cases: cases.map((c, i) => ({ id: `case-${i}`, input: c })),
    run: async (input) =>
      searchFn({ query: input.query, topK: k, vectorWeight: 0.5, minScore: 0 }),
    judge: async (input, actual, _expected) => {
      const relevant = new Set(input.relevantPaths);
      const paths = actual.hits.map((h) => h.vaultPath);

      return {
        [`precision@${k}`]: precisionAtK(paths, relevant, k),
        [`recall@${k}`]: recallAtK(paths, relevant, k),
        mrr: mrr(paths, relevant),
      };
    },
    // All three retrieval metrics are higher-is-better.
    thresholds: {
      ...(thresholds.precisionAtK !== undefined
        ? {
            [`precision@${k}`]: {
              value: thresholds.precisionAtK,
              direction: "at-least" as const,
            },
          }
        : {}),
      ...(thresholds.recallAtK !== undefined
        ? {
            [`recall@${k}`]: {
              value: thresholds.recallAtK,
              direction: "at-least" as const,
            },
          }
        : {}),
      ...(thresholds.mrr !== undefined
        ? { mrr: { value: thresholds.mrr, direction: "at-least" as const } }
        : {}),
    },
  };
}
