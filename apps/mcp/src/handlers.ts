/**
 * MCP tool handlers — pure delegation to application use cases.
 *
 * @packageDocumentation
 */
import { appError, ErrorCode } from "@alexandria/errors";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { ZodError } from "zod";
import { handleAnswer } from "./handlers/answer.js";
import { handleApprove } from "./handlers/approve.js";
import { handleAudit } from "./handlers/audit.js";
import { handleIntake } from "./handlers/intake.js";
import { handleLibrarian } from "./handlers/librarian.js";
import { handleReject } from "./handlers/reject.js";
import { handleResearch } from "./handlers/research.js";
import { handleReviewStatus, handleShowPatch } from "./handlers/review.js";
import { handleSearch } from "./handlers/search.js";
import type { McpToolResult } from "./results.js";
import { errorContent } from "./results.js";
import type { ToolHandler } from "./tool-call.js";
import { logger } from "./tool-call.js";

export type { McpToolResult } from "./results.js";

const HANDLERS: Readonly<Record<string, ToolHandler>> = {
  "alexandria/search": handleSearch,
  "alexandria/intake": handleIntake,
  "alexandria/librarian": handleLibrarian,
  "alexandria/patch:approve": handleApprove,
  "alexandria/patch:reject": handleReject,
  "alexandria/answer": handleAnswer,
  "alexandria/patch:show": handleShowPatch,
  "alexandria/review-status": handleReviewStatus,
  "alexandria/audit": handleAudit,
  "alexandria/research": handleResearch,
};

function failureContent(name: string, e: unknown): McpToolResult {
  if (e instanceof ZodError) {
    logger.warn({ tool: name, issues: e.issues }, "tool input rejected");
    const issues = e.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return errorContent(
      appError(
        ErrorCode.enum.VALIDATION_FAILED,
        `Invalid arguments for ${name}: ${issues}`,
      ),
    );
  }
  const msg = e instanceof Error ? e.message : String(e);
  logger.error({ tool: name, error: msg }, "tool execution error");
  return errorContent(appError(ErrorCode.enum.INTERNAL_ERROR, msg));
}

/**
 * Execute a named MCP tool against the container.
 */
export async function handleMcpTool(
  container: AlexandriaContainer,
  name: string,
  rawArgs: unknown,
): Promise<McpToolResult> {
  logger.info({ tool: name }, "tool invoked");

  try {
    const handler = Object.hasOwn(HANDLERS, name) ? HANDLERS[name] : undefined;
    if (handler === undefined) {
      return errorContent(
        appError(ErrorCode.enum.NOT_IMPLEMENTED, `Unknown tool: ${name}`),
      );
    }
    return await handler({ container, name, rawArgs });
  } catch (e: unknown) {
    return failureContent(name, e);
  }
}
