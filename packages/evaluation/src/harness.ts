/**
 * Evaluation harness: run a suite of eval cases and aggregate metrics.
 *
 * @packageDocumentation
 */
import type {
  EvalMetric,
  EvalSuite,
  EvaluationResult,
  MetricGate,
} from "@alexandria/contracts";
import {
  evalResultPassed,
  EvaluationResultSchema,
} from "@alexandria/contracts";
import { newEvalResultId } from "@alexandria/domain";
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

// ── Thresholds ────────────────────────────────────────────────────────────────

/**
 * A CI threshold for one metric. A bare number means "at-least" (the historical
 * meaning); use the object form for lower-is-better metrics such as latency,
 * cost, or hallucination rate.
 */
export type MetricThreshold =
  number | { value: number; direction: MetricGate["direction"] };

function toGate(value: number, threshold: MetricThreshold): MetricGate {
  const { value: limit, direction } =
    typeof threshold === "number"
      ? { value: threshold, direction: "at-least" as const }
      : threshold;

  return {
    threshold: limit,
    direction,
    passed: direction === "at-least" ? value >= limit : value <= limit,
  };
}

// ── Suite definition ──────────────────────────────────────────────────────────

export interface EvalSuiteDefinition<TInput, TOutput> {
  name: string;
  suite: EvalSuite;
  cases: EvalCase<TInput, TOutput>[];
  /** Function under test */
  run: (input: TInput) => Promise<TOutput>;
  /** Scoring function */
  judge: JudgeFn<TInput, TOutput>;
  /** Thresholds for CI gate: metric name → bound (bare number = at-least) */
  thresholds?: Record<string, MetricThreshold>;
  label?: string;
}

// ── Runner ────────────────────────────────────────────────────────────────────

export async function runEvalSuite<TInput, TOutput>(
  suiteDef: EvalSuiteDefinition<TInput, TOutput>,
  /** Vault HEAD at evaluation time — without it a result cannot be compared to another. */
  options: { commitSha?: string } = {},
): Promise<Result<EvaluationResult>> {
  const startedAt = Date.now();
  logger.info(
    { suite: suiteDef.name, cases: suiteDef.cases.length },
    "eval suite start",
  );

  if (suiteDef.cases.length === 0) {
    return err(appError("INTERNAL_ERROR", "Eval suite has no cases"));
  }

  const metricAggregator = new Map<string, number[]>();
  let casesFailed = 0;

  for (const evalCase of suiteDef.cases) {
    try {
      const actual = await suiteDef.run(evalCase.input);
      const scores = await suiteDef.judge(
        evalCase.input,
        actual,
        evalCase.expected,
      );

      for (const [metricName, value] of Object.entries(scores)) {
        const existing = metricAggregator.get(metricName) ?? [];
        existing.push(value);
        metricAggregator.set(metricName, existing);
      }
    } catch (e: unknown) {
      casesFailed++;
      logger.error(
        { caseId: evalCase.id, error: String(e) },
        "eval case failed",
      );
    }
  }

  const metrics: EvalMetric[] = [];
  for (const [name, values] of metricAggregator) {
    const avg = values.reduce((s, v) => s + v, 0) / values.length;
    const threshold = suiteDef.thresholds?.[name];
    metrics.push({
      name,
      value: avg,
      ...(threshold !== undefined ? { gate: toGate(avg, threshold) } : {}),
    });
  }

  // Every case threw, so there is nothing to judge. `[].every(...)` is `true`,
  // which would turn a completely broken retrieval stack into a green CI run —
  // and `EvaluationResultSchema` requires at least one metric anyway.
  if (metrics.length === 0) {
    return err(
      appError(
        "INTERNAL_ERROR",
        `Eval suite "${suiteDef.name}" produced no metrics ` +
          `(${casesFailed}/${suiteDef.cases.length} cases failed)`,
      ),
    );
  }

  const allPassed = evalResultPassed(metrics) && casesFailed === 0;

  const durationMs = Date.now() - startedAt;
  logger.info(
    { suite: suiteDef.name, passed: allPassed, durationMs },
    "eval suite complete",
  );

  // Parsed rather than asserted: the schema is the contract, and it was being
  // bypassed by a bare object literal.
  return ok(
    EvaluationResultSchema.parse({
      id: newEvalResultId(),
      schemaVersion: 1,
      suite: suiteDef.suite,
      label: suiteDef.label ?? suiteDef.name,
      metrics,
      passed: allPassed,
      casesFailed,
      evaluatedAt: new Date().toISOString(),
      durationMs,
      ...(options.commitSha !== undefined
        ? { commitSha: options.commitSha }
        : {}),
    }),
  );
}

// ── CI gate ───────────────────────────────────────────────────────────────────

export interface CiGateOptions {
  /**
   * If true, emit an extra aggregate error log when any suite fails.
   * This is a logging switch only — a library never terminates the host
   * process. Callers decide what to do with the returned boolean (a CLI
   * transport is the right place to `process.exit(1)`).
   */
  failFast?: boolean;
}

/** Returns true when every supplied result passes its thresholds. Never exits. */
export function checkCiGate(
  results: EvaluationResult[],
  options: CiGateOptions = {},
): boolean {
  let allPassed = true;

  for (const result of results) {
    const failingMetrics = result.metrics.filter(
      (m) => m.gate?.passed === false,
    );

    if (!evalResultPassed(result.metrics) || result.casesFailed > 0) {
      allPassed = false;
      logger.error(
        {
          suite: result.suite,
          label: result.label,
          failingMetrics: failingMetrics.map((m) => m.name),
          casesFailed: result.casesFailed,
        },
        "eval gate failed",
      );
    } else {
      logger.info(
        { suite: result.suite, label: result.label },
        "eval gate passed",
      );
    }
  }

  if (!allPassed && options.failFast === true) {
    logger.error(
      { suites: results.length },
      "eval gate failed; caller should fail the build",
    );
  }

  return allPassed;
}
