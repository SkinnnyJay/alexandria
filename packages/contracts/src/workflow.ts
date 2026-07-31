/**
 * WorkflowRun and WorkflowStep: the typed execution model for LLM pipelines.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { WorkflowRunId, SessionId } from "@alexandria/domain";

// ── Step ──────────────────────────────────────────────────────────────────────

export const StepStatus = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "retrying",
]);
export type StepStatus = z.infer<typeof StepStatus>;

export const WorkflowStepSchema = z.object({
  name: z.string().min(1),
  status: StepStatus,
  /** Serialized JSON-safe typed input */
  input: z.unknown(),
  /** Serialized JSON-safe typed output */
  output: z.unknown().optional(),
  error: z.string().optional(),
  /** Tokens consumed by any LLM calls in this step */
  tokensUsed: z.number().int().nonnegative().default(0),
  /** LLM cost in USD for this step */
  costUsd: z.number().nonnegative().default(0),
  startedAt: z.string().datetime().optional(),
  finishedAt: z.string().datetime().optional(),
  /** Number of attempts (starts at 1) */
  attempt: z.number().int().min(1).default(1),
  maxAttempts: z.number().int().min(1).default(3),
});
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>;

// ── Run ───────────────────────────────────────────────────────────────────────

export const WorkflowRunStatus = z.enum([
  "pending",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "waiting-approval",
]);
export type WorkflowRunStatus = z.infer<typeof WorkflowRunStatus>;

export const WorkflowRunSchema = z.object({
  id: WorkflowRunId,
  schemaVersion: z.literal(1),
  /** Human-readable name for this workflow type */
  workflowName: z.string().min(1),
  status: WorkflowRunStatus,
  steps: z.array(WorkflowStepSchema).default([]),
  /** Serialized initial trigger input */
  triggerInput: z.unknown(),
  /** Total tokens across all steps */
  totalTokensUsed: z.number().int().nonnegative().default(0),
  /** Total LLM cost in USD */
  totalCostUsd: z.number().nonnegative().default(0),
  /** Budget ceiling in USD (0 = unlimited) */
  budgetUsd: z.number().nonnegative().default(0),
  sessionId: SessionId.optional(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().optional(),
  error: z.string().optional(),
});
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>;
