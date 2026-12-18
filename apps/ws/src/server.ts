import type { AlexandriaConfig, Env } from "@alexandria/config";
import {
  assertLlmKeysPresent,
  loadEnv,
  requireConfig,
} from "@alexandria/config";
import { MAX_WS_PAYLOAD_BYTES } from "@alexandria/contracts";
import { initLogger } from "@alexandria/observability";
import type { AlexandriaContainer } from "@alexandria/runtime";
import {
  BAD_TOKEN_HINT,
  TOKEN_REQUIRED_HINT,
  createContainer,
  isLoopbackOnlyRequest,
  registerGracefulShutdown,
} from "@alexandria/runtime";
import { WebSocketServer } from "ws";
import { assertWsBindingAllowed, isWsAuthorized } from "./auth.js";
import { attachWsHandlers } from "./connection.js";
import { logger } from "./logger.js";
import { errorMessage } from "@alexandria/errors";

const UNAUTHORIZED_STATUS = 401;
const FORBIDDEN_STATUS = 403;

function loadConfig(env: Env): AlexandriaConfig {
  try {
    const config = requireConfig();
    assertLlmKeysPresent(config, env);
    return config;
  } catch (e) {
    const msg = errorMessage(e);
    logger.error({ err: msg }, "Failed to load config (WS is fail-closed)");
    return process.exit(1);
  }
}

/** Validate the bind before the container opens SQLite and the vault. */
function checkBinding(env: Env): void {
  try {
    assertWsBindingAllowed(env);
  } catch (e) {
    const msg = errorMessage(e);
    logger.error({ host: env.HOST }, msg);
    process.exit(1);
  }
}

function listen(env: Env): WebSocketServer {
  const apiToken = env.ALEX_API_TOKEN;
  return new WebSocketServer({
    host: env.HOST,
    port: env.PORT,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    ...(apiToken !== undefined
      ? {
          verifyClient: (info, done) =>
            done(
              isWsAuthorized(info.req.headers.authorization, apiToken),
              UNAUTHORIZED_STATUS,
              BAD_TOKEN_HINT,
            ),
        }
      : {
          verifyClient: (info, done) =>
            done(
              isLoopbackOnlyRequest({
                origin: info.req.headers.origin,
                host: info.req.headers.host,
              }),
              FORBIDDEN_STATUS,
              TOKEN_REQUIRED_HINT,
            ),
        }),
  });
}

function shutdownOnSignal(
  wss: WebSocketServer,
  container: AlexandriaContainer,
): void {
  registerGracefulShutdown(
    async (signal) => {
      logger.info({ signal }, "Shutting down Alexandria WS");
      await new Promise<void>((resolve, reject) => {
        wss.close((error) => (error ? reject(error) : resolve()));
      });
      await container.close();
    },
    {
      onError: (error, signal) => {
        logger.error({ err: error, signal }, "WS shutdown failed");
        process.exitCode = 1;
      },
    },
  );
}

export async function startWsServer(): Promise<void> {
  initLogger({ level: "info", name: "alex-ws" });
  const env = loadEnv();
  const config = loadConfig(env);
  initLogger({ level: config.logLevel });
  checkBinding(env);
  const container = await createContainer(config);
  const wss = listen(env);
  attachWsHandlers(wss, container);
  logger.info({ host: env.HOST, port: env.PORT }, "Alexandria WS listening");
  shutdownOnSignal(wss, container);
}
