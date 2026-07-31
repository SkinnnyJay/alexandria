/**
 * ResearchRun: a LabWiki-style experiment run record.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { ResearchRunId, WorkflowRunId, PageId } from "@alexandria/domain";

export const ResearchMetric = z.object({
  name: z.string().min(1),
  value: z.number(),
  unit: z.string().optional(),
  step: z.number().int().nonnegative().optional(),
});
export type ResearchMetric = z.infer<typeof ResearchMetric>;

export const ResearchRunSchema = z.object({
  id: ResearchRunId,
  schemaVersion: z.literal(1),
  /** Human-readable experiment name */
  name: z.string().min(1),
  /** Experiment description / hypothesis */
  description: z.string().min(1),
  status: z.enum(["pending", "running", "succeeded", "failed", "cancelled"]),
  /** Docker image or script used */
  runner: z.string().min(1),
  /** Input configuration for the run */
  config: z.record(z.string(), z.unknown()).default({}),
  metrics: z.array(ResearchMetric).default([]),
  /** Raw stdout/stderr from the runner (truncated to 64KB) */
  logs: z.string().default(""),
  /** Vault path for the generated wiki page */
  wikiPagePath: z.string().optional(),
  wikiPageId: PageId.optional(),
  workflowRunId: WorkflowRunId.optional(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().optional(),
  /** Container exit code */
  exitCode: z.number().int().optional(),
});
export type ResearchRun = z.infer<typeof ResearchRunSchema>;
