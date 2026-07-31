/**
 * Session and SessionEvent: the operational event log for an agent session.
 * Sessions are ephemeral (SQLite), never written to Git.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { SessionId, WorkflowRunId, PatchId, SourceId } from "@alexandria/domain";

// ── Session event types ────────────────────────────────────────────────────────

export const SessionEventKind = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("workflow-started"),
    workflowRunId: WorkflowRunId,
    workflowName: z.string(),
  }),
  z.object({
    kind: z.literal("workflow-completed"),
    workflowRunId: WorkflowRunId,
    status: z.enum(["succeeded", "failed", "cancelled"]),
    tokensUsed: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
  }),
  z.object({
    kind: z.literal("source-acquired"),
    sourceId: SourceId,
    uri: z.string(),
  }),
  z.object({
    kind: z.literal("patch-staged"),
    patchId: PatchId,
    targetPath: z.string(),
  }),
  z.object({
    kind: z.literal("patch-approved"),
    patchId: PatchId,
    approver: z.enum(["human", "policy"]),
  }),
  z.object({
    kind: z.literal("patch-rejected"),
    patchId: PatchId,
    reason: z.string(),
  }),
  z.object({
    kind: z.literal("patch-committed"),
    patchId: PatchId,
    commitSha: z.string(),
  }),
  z.object({
    kind: z.literal("user-message"),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
  }),
  z.object({
    kind: z.literal("tool-invoked"),
    toolName: z.string(),
    input: z.unknown(),
  }),
  z.object({
    kind: z.literal("tool-result"),
    toolName: z.string(),
    output: z.unknown(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
]);
export type SessionEventKind = z.infer<typeof SessionEventKind>;

export const SessionEventSchema = z.object({
  id: z.number().int().nonnegative(), // auto-increment from SQLite
  sessionId: SessionId,
  seq: z.number().int().nonnegative(),
  occurredAt: z.string().datetime(),
  payload: SessionEventKind,
});
export type SessionEvent = z.infer<typeof SessionEventSchema>;

// ── Session ───────────────────────────────────────────────────────────────────

export const SessionSchema = z.object({
  id: SessionId,
  schemaVersion: z.literal(1),
  /** Transport that initiated the session: cli, mcp, api, test */
  transport: z.enum(["cli", "mcp", "api", "tui", "ws", "test"]),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
  /** Total tokens across all workflow runs */
  totalTokensUsed: z.number().int().nonnegative().default(0),
  /** Total LLM cost in USD */
  totalCostUsd: z.number().nonnegative().default(0),
  metadata: z.record(z.string(), z.unknown()).default({}),
});
export type Session = z.infer<typeof SessionSchema>;
