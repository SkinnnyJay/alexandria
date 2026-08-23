/**
 * EvaluationResult: measured quality output for a workflow or system component.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { EvalResultId } from "@alexandria/domain";

// ── Metric ────────────────────────────────────────────────────────────────────

/**
 * A CI gate on a single metric. Present means "gated", absent means "ungated".
 * All three fields are required together, so a threshold without a direction,
 * or a verdict without a threshold, is unrepresentable.
 */
export const MetricGate = z.object({
  threshold: z.number(),
  /** "at-least" → value >= threshold; "at-most" → value <= threshold */
  direction: z.enum(["at-least", "at-most"]),
  /** Verdict recorded when the metric was measured */
  passed: z.boolean(),
});
export type MetricGate = z.infer<typeof MetricGate>;

export const EvalMetric = z.object({
  name: z.string().min(1),
  value: z.number(),
  unit: z.string().optional(),
  /** Absent means the metric is reported but never gates CI */
  gate: MetricGate.optional(),
});
export type EvalMetric = z.infer<typeof EvalMetric>;

/**
 * The single definition of "did this eval pass": every gated metric passed.
 * Ungated metrics never fail a run. Lives here so producers (the harness) and
 * consumers (the CI gate) cannot drift apart.
 */
export function evalResultPassed(metrics: readonly EvalMetric[]): boolean {
  return metrics.every((m) => m.gate === undefined || m.gate.passed);
}

// ── Result ────────────────────────────────────────────────────────────────────

/** Suites that exist. `custom` covers anything defined by a caller. */
export const EvalSuite = z.enum(["retrieval", "custom"]);
export type EvalSuite = z.infer<typeof EvalSuite>;

export const EvaluationResultSchema = z.object({
  id: EvalResultId,
  schemaVersion: z.literal(1),
  suite: EvalSuite,
  /** Human-readable name for this eval run */
  label: z.string().min(1),
  metrics: z.array(EvalMetric).min(1),
  /** Derived: see evalResultPassed. True if every gated metric passed. */
  passed: z.boolean(),
  /**
   * Cases that threw instead of producing a score. A case that errors is a
   * broken eval, not a data point — averaging over the survivors alone would
   * report a healthy number for a half-dead suite.
   */
  casesFailed: z.number().int().nonnegative().default(0),
  /** Git commit SHA the eval was run against */
  commitSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
  evaluatedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
});
export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;
