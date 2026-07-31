/**
 * Evaluation harness: run a suite of eval cases and aggregate metrics.
 *
 * @packageDocumentation
 */
import type { EvalMetric, EvaluationResult } from "@alexandria/contracts";
import { newEvalResultId } from "@alexandria/domain";
import type { EvalSuite } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const logger = createLogger("evaluation");

// ── Eval case ─────────────────────────────────────────────────────────────────

export interface EvalCase<TInput, TOutput> {
  id: string;
  input: TInput;
  /** Expected output for deterministic comparison */
  expected?: TOutput;
  /** Optional tags for filtering */
  tags?: string[];
}

// ── Judge ─────────────────────────────────────────────────────────────────────

export type JudgeFn<TInput, TOutput> = (
  input: TInput,
  actual: TOutput,
  expected?: TOutput,
) => Promise<Record<string, number>>;

// ── Suite definition ──────────────────────────────────────────────────────────

export interface EvalSuiteDefinition<TInput, TOutput> {
  name: string;
  suite: EvalSuite;
  cases: EvalCase<TInput, TOutput>[];
  /** Function under test */
  run: (input: TInput) => Promise<TOutput>;
  /** Scoring function */
  judge: JudgeFn<TInput, TOutput>;
  /** Thresholds for CI gate: metric name → minimum acceptable value */
  thresholds?: Record<string, number>;
  label?: string;
}

// ── Runner ────────────────────────────────────────────────────────────────────

export async function runEvalSuite<TInput, TOutput>(
  suiteDef: EvalSuiteDefinition<TInput, TOutput>,
): Promise<Result<EvaluationResult>> {
  const startedAt = Date.now();
  logger.info({ suite: suiteDef.name, cases: suiteDef.cases.length }, "eval suite start");

  if (suiteDef.cases.length === 0) {
    return err(appError("INTERNAL_ERROR", "Eval suite has no cases"));
  }

  const metricAggregator = new Map<string, number[]>();

  for (const evalCase of suiteDef.cases) {
    try {
      const actual = await suiteDef.run(evalCase.input);
      const scores = await suiteDef.judge(evalCase.input, actual, evalCase.expected);

      for (const [metricName, value] of Object.entries(scores)) {
        const existing = metricAggregator.get(metricName) ?? [];
        existing.push(value);
        metricAggregator.set(metricName, existing);
      }
    } catch (e: unknown) {
      logger.warn({ caseId: evalCase.id, error: String(e) }, "eval case failed");
    }
  }

  const metrics: EvalMetric[] = [];
  for (const [name, values] of metricAggregator) {
    const avg = values.reduce((s, v) => s + v, 0) / values.length;
    const threshold = suiteDef.thresholds?.[name];
    metrics.push({
      name,
      value: avg,
      higherIsBetter: true,
      ...(threshold !== undefined ? { threshold, passed: avg >= threshold } : {}),
    });
  }

  const allPassed = metrics
    .filter((m) => m.threshold !== undefined)
    .every((m) => m.passed === true);

  const durationMs = Date.now() - startedAt;
  logger.info({ suite: suiteDef.name, passed: allPassed, durationMs }, "eval suite complete");

  return ok({
    id: newEvalResultId(),
    schemaVersion: 1 as const,
    suite: suiteDef.suite,
    label: suiteDef.label ?? suiteDef.name,
    metrics,
    passed: allPassed,
    evaluatedAt: new Date().toISOString(),
    durationMs,
  });
}

// ── CI gate ───────────────────────────────────────────────────────────────────

export interface CiGateOptions {
  /** If true, print results and exit(1) on failure */
  failFast?: boolean;
}

export function checkCiGate(results: EvaluationResult[], options: CiGateOptions = {}): boolean {
  let allPassed = true;

  for (const result of results) {
    const failingMetrics = result.metrics.filter(
      (m) => m.threshold !== undefined && m.passed === false,
    );

    if (!result.passed || failingMetrics.length > 0) {
      allPassed = false;
      logger.error(
        { suite: result.suite, label: result.label, failingMetrics: failingMetrics.map((m) => m.name) },
        "eval gate failed",
      );
    } else {
      logger.info({ suite: result.suite, label: result.label }, "eval gate passed");
    }
  }

  if (!allPassed && options.failFast) {
    process.exit(1);
  }

  return allPassed;
}
