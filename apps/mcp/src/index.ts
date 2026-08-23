/**
 * Alexandria MCP server — stdio transport.
 * Tools delegate entirely to application use cases; no business logic here.
 *
 * @packageDocumentation
 */
import { createRequire } from "node:module";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { initLogger, createLogger } from "@alexandria/observability";
import {
  requireConfig,
  assertLlmKeysPresent,
  loadEnv,
} from "@alexandria/config";
import {
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  PageKind,
  KnowledgeState,
} from "@alexandria/contracts";
import {
  createContainer,
  isMainModule,
  registerGracefulShutdown,
} from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { handleMcpTool } from "./handlers.js";

export { handleMcpTool } from "./handlers.js";
export * from "./schemas.js";

const logger = createLogger("mcp");

const { version: SERVER_VERSION } = createRequire(import.meta.url)(
  "../package.json",
) as { version: string };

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
        kinds: {
          type: "array",
          items: { type: "string" },
          description: `Filter by page kind: ${PageKind.options.join(", ")}`,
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
    name: "alexandria/patch:show",
    description:
      "Show a staged patch's unified diff before approving it. " +
      "Set includeContent to also return the full proposed file.",
    inputSchema: {
      type: "object",
      properties: {
        patchId: {
          type: "string",
          description: "Patch to read (kp_ prefixed ULID)",
        },
        includeContent: {
          type: "boolean",
          description: "Include the full proposed file content",
        },
      },
      required: ["patchId"],
    },
  },
  {
    name: "alexandria/review-status",
    description:
      "List patches in a lifecycle state. Defaults to staged — the review queue.",
    inputSchema: {
      type: "object",
      properties: {
        state: {
          type: "string",
          description: `One of: ${KnowledgeState.options.join(", ")}`,
        },
      },
    },
  },
  {
    name: "alexandria/audit",
    description:
      "Read the audit trail. Pass sessionId for a session and its event log, " +
      "or patchId for the decisions recorded against a patch. Exactly one is required.",
    inputSchema: {
      type: "object",
      properties: {
        sessionId: {
          type: "string",
          description: "Session to read (ses_ prefixed ULID)",
        },
        patchId: {
          type: "string",
          description: "Patch whose decisions to read (kp_ prefixed ULID)",
        },
      },
    },
  },
  {
    name: "alexandria/research",
    description:
      "Run a Docker research experiment (requires research/public policy).",
    inputSchema: {
      type: "object",
      properties: {
        image: { type: "string" },
        name: { type: "string" },
        description: { type: "string" },
        env: {
          type: "array",
          items: { type: "string" },
          description: "Environment variables as KEY=VALUE",
        },
        volumes: {
          type: "array",
          items: { type: "string" },
          description: "Bind mounts as HOST:CONTAINER",
        },
        timeoutMs: {
          type: "number",
          description: "Kill the container after this many milliseconds",
        },
      },
      required: ["image", "name"],
    },
  },
] as const;

export async function createMcpServer(
  container: AlexandriaContainer,
): Promise<Server> {
  const server = new Server(
    { name: "alexandria", version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [...TOOLS],
  }));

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
  // Re-applied now that config is loaded. The bootstrap level above only exists
  // so failures *while* loading config are visible; without this line
  // `logLevel` in alexandria.yaml is documented but does nothing on the
  // servers, because `createContainer` will not override an initialised logger.
  initLogger({ level: config.logLevel });
  const container = await createContainer(config);
  const server = await createMcpServer(container);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logger.info("Alexandria MCP server started on stdio");
  registerGracefulShutdown(
    async (signal) => {
      logger.info({ signal }, "Shutting down Alexandria MCP server");
      await server.close();
      await container.close();
    },
    {
      onError: (error, signal) => {
        logger.error({ err: error, signal }, "MCP shutdown failed");
        process.exitCode = 1;
      },
    },
  );
}
