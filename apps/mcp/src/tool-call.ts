import { createLogger } from "@alexandria/observability";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { McpToolResult } from "./results.js";

export const TRANSPORT = "mcp";
export const JSON_INDENT = 2;

export const logger: ReturnType<typeof createLogger> = createLogger(TRANSPORT);

export interface ToolCall {
  container: AlexandriaContainer;
  name: string;
  rawArgs: unknown;
}

export type ToolHandler = (call: ToolCall) => Promise<McpToolResult>;
