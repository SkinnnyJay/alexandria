/**
 * The retrieval CI gate: fixture → suite → run → pass/fail.
 *
 * The thresholds, the default `k`, and the gate decision are evaluation policy.
 * They lived in `apps/cli`, which ADR-0010 forbids — a transport parses input,
 * calls a use case, and formats output. Keeping them here means changing the
 * MRR floor is a one-line change in one place, and adding `eval` to another
 * transport does not duplicate the policy.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type {
  EvaluationResult,
  RetrievalQuery,
  RetrievalResult,
} from "@alexandria/contracts";
import { runEvalSuite, checkCiGate } from "./harness.js";
import { buildRetrievalEvalSuite } from "./retrieval-eval.js";
import type { RetrievalEvalCase } from "./retrieval-eval.js";

/**
 * Minimum acceptable retrieval quality.
 *
 * Deliberately low: this is a smoke gate that catches a broken index, not a
 * quality target. Raise it as the fixture grows.
 */
export const RETRIEVAL_GATE_THRESHOLDS = {
  mrr: 0.1,
  recallAtK: 0.1,
} as const;

export interface RetrievalGateResult {
  report: EvaluationResult;
  /** False when a metric is below its floor, or any case failed to run. */
  passed: boolean;
}

export async function runRetrievalGate(
  cases: RetrievalEvalCase[],
  searchFn: (query: RetrievalQuery) => Promise<RetrievalResult>,
  options: { topK?: number; commitSha?: string } = {},
): Promise<Result<RetrievalGateResult>> {
  const suite = buildRetrievalEvalSuite(cases, searchFn, {
    ...(options.topK !== undefined ? { topK: options.topK } : {}),
    thresholds: { ...RETRIEVAL_GATE_THRESHOLDS },
  });

  const report = await runEvalSuite(
    suite,
    options.commitSha !== undefined ? { commitSha: options.commitSha } : {},
  );
  if (!report.ok) return report;

  return {
    ok: true,
    value: { report: report.value, passed: checkCiGate([report.value]) },
  };
}
