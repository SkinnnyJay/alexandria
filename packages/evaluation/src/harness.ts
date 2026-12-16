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
  MetricDirection,
} from "@alexandria/contracts";
import { newEvalResultId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import { createLogger } from "@alexandria/observability";

const logger = createLogger("evaluation");
const AT_LEAST = MetricDirection.enum["at-least"];

export interface EvalCase<TInput, TOutput> {
  id: string;
  input: TInput;
  /** Expected output for deterministic comparison */
  expected?: TOutput;
  /** Optional tags for filtering */
  tags?: string[];
}

export type JudgeFn<TInput, TOutput> = (
  input: TInput,
  actual: TOutput,
  expected?: TOutput,
) => Promise<Record<string, number>>;

/**
 * A CI threshold for one metric. A bare number means "at-least" (the default
 * meaning); use the object form for lower-is-better metrics such as latency,
 * cost, or hallucination rate.
 */
export type MetricThreshold =
  number | { value: number; direction: MetricGate["direction"] };

function toGate(value: number, threshold: MetricThreshold): MetricGate {
  const { value: limit, direction } =
    typeof threshold === "number"
      ? { value: threshold, direction: AT_LEAST }
      : threshold;

  return {
    threshold: limit,
    direction,
    passed: direction === AT_LEAST ? value >= limit : value <= limit,
  };
}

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

async function scoreCases<TInput, TOutput>(
  suiteDef: EvalSuiteDefinition<TInput, TOutput>,
) {
  const scoresByMetric = new Map<string, number[]>();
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
        const existing = scoresByMetric.get(metricName) ?? [];
        existing.push(value);
        scoresByMetric.set(metricName, existing);
      }
    } catch (e: unknown) {
      casesFailed++;
      logger.error(
        { caseId: evalCase.id, error: String(e) },
        "eval case failed",
      );
    }
  }
  return { scoresByMetric, casesFailed };
}

/** Average each metric and apply its threshold, if any. */
function aggregate(
  scoresByMetric: Map<string, number[]>,
  thresholds: Record<string, MetricThreshold> | undefined,
): EvalMetric[] {
  return [...scoresByMetric].map(([name, values]) => {
    const avg = values.reduce((s, v) => s + v, 0) / values.length;
    const threshold = thresholds?.[name];
    return {
      name,
      value: avg,
      ...(threshold !== undefined ? { gate: toGate(avg, threshold) } : {}),
    };
  });
}

export async function runEvalSuite<TInput, TOutput>(
  suiteDef: EvalSuiteDefinition<TInput, TOutput>,
  options: { commitSha?: string } = {},
): Promise<Result<EvaluationResult>> {
  const startedAt = Date.now();
  logger.info(
    { suite: suiteDef.name, cases: suiteDef.cases.length },
    "eval suite start",
  );

  if (suiteDef.cases.length === 0) {
    return err(
      appError(ErrorCode.enum.INTERNAL_ERROR, "Eval suite has no cases"),
    );
  }

  const { scoresByMetric, casesFailed } = await scoreCases(suiteDef);
  const metrics = aggregate(scoresByMetric, suiteDef.thresholds);

  // `[].every()` is true: without this, an all-errored suite would pass CI.
  if (metrics.length === 0) {
    return err(
      appError(
        ErrorCode.enum.INTERNAL_ERROR,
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
