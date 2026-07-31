/**
 * EvaluationResult: measured quality output for a workflow or system component.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { EvalResultId, WorkflowRunId } from "@alexandria/domain";

// ── Metric ────────────────────────────────────────────────────────────────────

export const EvalMetric = z.object({
  name: z.string().min(1),
  value: z.number(),
  unit: z.string().optional(),
  /** Higher is better */
  higherIsBetter: z.boolean().default(true),
  /** Minimum acceptable value for CI gate */
  threshold: z.number().optional(),
  passed: z.boolean().optional(),
});
export type EvalMetric = z.infer<typeof EvalMetric>;

// ── Result ────────────────────────────────────────────────────────────────────

export const EvalSuite = z.enum([
  "retrieval",
  "compilation",
  "contradiction-detection",
  "research-quality",
  "hallucination",
  "synthesis",
  "citation",
  "freshness",
  "benchmark",
  "custom",
]);
export type EvalSuite = z.infer<typeof EvalSuite>;

export const EvaluationResultSchema = z.object({
  id: EvalResultId,
  schemaVersion: z.literal(1),
  suite: EvalSuite,
  /** Human-readable name for this eval run */
  label: z.string().min(1),
  metrics: z.array(EvalMetric).min(1),
  /** true if ALL metrics with a threshold passed */
  passed: z.boolean(),
  /** Optional link to the workflow run being evaluated */
  workflowRunId: WorkflowRunId.optional(),
  /** Git commit SHA the eval was run against */
  commitSha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  evaluatedAt: z.string().datetime(),
  durationMs: z.number().int().nonnegative(),
  notes: z.string().optional(),
});
export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;
