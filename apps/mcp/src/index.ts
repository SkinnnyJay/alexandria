/**
 * Alexandria MCP server — stdio transport.
 * Tools delegate entirely to application use cases; no business logic here.
 *
 * @packageDocumentation
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { initLogger, createLogger } from "@alexandria/observability";
import { requireConfig, assertLlmKeysPresent, loadEnv } from "@alexandria/config";
import { DEFAULT_LIBRARIAN_MAX_CANDIDATES } from "@alexandria/contracts";
import { createContainer, isMainModule } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { handleMcpTool } from "./handlers.js";

export { handleMcpTool } from "./handlers.js";
export * from "./schemas.js";

const logger = createLogger("mcp");

// ── Tool registry ─────────────────────────────────────────────────────────────

export const TOOLS = [
  {
    name: "alexandria/search",
    description:
      "Search the knowledge vault using hybrid BM25 retrieval. " +
      "Set assembleContext=true to get a formatted context block with citations for LLM injection.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Natural language search query" },
        topK: { type: "number", description: "Max results (default 8)" },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Filter by tags (AND)",
        },
        assembleContext: {
          type: "boolean",
          description: "Return assembled context block with citations",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "alexandria/intake",
    description:
      "Acquire a URL or file path as a knowledge source. " +
      "Fetches content, extracts claims, and stages a KnowledgePatch for review.",
    inputSchema: {
      type: "object",
      properties: {
        uri: { type: "string", description: "URL or file path to acquire" },
        trust: { type: "string", enum: ["untrusted", "standard", "trusted"] },
        title: { type: "string", description: "Optional title override" },
      },
      required: ["uri"],
    },
  },
  {
    name: "alexandria/librarian",
    description:
      "Run the Librarian maintenance pass to detect stale, stub, untagged, or duplicate pages.",
    inputSchema: {
      type: "object",
      properties: {
        dryRun: {
          type: "boolean",
          description: "Report candidates without applying patches",
        },
        maxCandidates: {
          type: "number",
          description: `Limit candidates (default ${DEFAULT_LIBRARIAN_MAX_CANDIDATES})`,
        },
      },
    },
  },
  {
    name: "alexandria/patch:approve",
    description: "Approve a staged patch; optionally auto-commit to the vault.",
    inputSchema: {
      type: "object",
      properties: {
        patchId: { type: "string" },
        reason: { type: "string" },
        autoCommit: { type: "boolean" },
      },
      required: ["patchId"],
    },
  },
  {
    name: "alexandria/patch:reject",
    description: "Reject a staged patch.",
    inputSchema: {
      type: "object",
      properties: {
        patchId: { type: "string" },
        reason: { type: "string" },
      },
      required: ["patchId"],
    },
  },
  {
    name: "alexandria/answer",
    description: "Answer a question from vault context with citations.",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string" },
        topK: { type: "number" },
      },
      required: ["question"],
    },
  },
  {
    name: "alexandria/review-status",
    description: "List staged patches awaiting review.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "alexandria/research",
    description: "Run a Docker research experiment (requires research/public policy).",
    inputSchema: {
      type: "object",
      properties: {
        image: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
      },
      required: ["image", "name"],
    },
  },
] as const;

export async function createMcpServer(
  container: AlexandriaContainer,
): Promise<Server> {
  const server = new Server(
    { name: "alexandria", version: "0.1.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...TOOLS] }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    return handleMcpTool(container, name, rawArgs);
  });

  return server;
}

if (isMainModule(import.meta.url)) {
  initLogger({ level: "info", name: "alex-mcp" });
  let config;
  try {
    config = requireConfig();
    assertLlmKeysPresent(config, loadEnv());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error(
      { err: msg },
      "Failed to load Alexandria config (MCP is fail-closed)",
    );
    process.exit(1);
  }
  const container = await createContainer(config);
  const server = await createMcpServer(container);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("Alexandria MCP server started on stdio");
}
