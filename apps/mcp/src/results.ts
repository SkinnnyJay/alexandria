import type { AppError } from "@alexandria/errors";

export type McpToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
};

export function textResult(text: string): McpToolResult {
  return { content: [{ type: "text", text }] };
}

export function jsonResult(value: unknown, indent?: number): McpToolResult {
  return textResult(JSON.stringify(value, null, indent));
}

export function textError(text: string): McpToolResult {
  return { isError: true, ...textResult(text) };
}

export function errorContent(error: AppError): McpToolResult {
  return textError(
    JSON.stringify({ code: error.code, message: error.message }),
  );
}

export function invalidPatchId(raw: string): McpToolResult {
  return textError(`Invalid patch ID: ${raw}`);
}
