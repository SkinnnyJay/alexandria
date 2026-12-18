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
import { initLogger } from "@alexandria/observability";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  requireConfig,
  assertLlmKeysPresent,
  loadEnv,
} from "@alexandria/config";
import {
  createContainer,
  isMainModule,
  registerGracefulShutdown,
} from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { handleMcpTool } from "./handlers.js";
import { logger } from "./tool-call.js";
import { TOOLS } from "./tools.js";
import { errorMessage } from "@alexandria/errors";

export { handleMcpTool } from "./handlers.js";
export * from "./schemas.js";
export { TOOLS } from "./tools.js";

const { version: SERVER_VERSION } = createRequire(import.meta.url)(
  "../package.json",
) as { version: string };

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
  let config: AlexandriaConfig;
  try {
    config = requireConfig();
    assertLlmKeysPresent(config, loadEnv());
  } catch (e) {
    const msg = errorMessage(e);
    logger.error(
      { err: msg },
      "Failed to load Alexandria config (MCP is fail-closed)",
    );
    process.exit(1);
  }
  // createContainer will not override an initialised logger, so apply logLevel here.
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
