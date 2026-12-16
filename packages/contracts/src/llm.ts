/**
 * LLM request/response envelopes for crossing the adapter boundary.
 *
 * @packageDocumentation
 */
import { z } from "zod";

export const DEFAULT_LLM_MAX_TOKENS = 4096;
export const DEFAULT_LLM_TEMPERATURE = 0.2;

export const ModelRole = z.enum(["system", "user", "assistant"]);
export type ModelRole = z.infer<typeof ModelRole>;

export const ModelMessage = z.object({
  role: ModelRole,
  content: z.string(),
});
export type ModelMessage = z.infer<typeof ModelMessage>;

export const ModelRequest = z.object({
  /** Model identifier: e.g. "claude-opus-4-5", "gpt-4o", "gemini-2.0-flash" */
  model: z.string().min(1),
  messages: z.array(ModelMessage).min(1),
  /** Maximum tokens to generate */
  maxTokens: z.number().int().positive().default(DEFAULT_LLM_MAX_TOKENS),
  /** Sampling temperature 0-1 */
  temperature: z.number().min(0).max(1).default(DEFAULT_LLM_TEMPERATURE),
  /** Optional JSON schema to constrain output */
  outputSchema: z.record(z.string(), z.unknown()).optional(),
  /** Stop sequences */
  stop: z.array(z.string()).optional(),
  /** Caller-assigned label for cost tracking */
  label: z.string().optional(),
});
export type ModelRequest = z.infer<typeof ModelRequest>;

export const ModelUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** Estimated cost in USD */
  estimatedCostUsd: z.number().nonnegative(),
});
export type ModelUsage = z.infer<typeof ModelUsage>;

export const ModelResponse = z.object({
  content: z.string(),
  usage: ModelUsage,
  /** Model actually used (may differ from requested due to routing) */
  model: z.string(),
  /** Whether output was truncated due to token limit */
  truncated: z.boolean().default(false),
});
export type ModelResponse = z.infer<typeof ModelResponse>;
