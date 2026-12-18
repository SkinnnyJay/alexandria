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
  createAuthFailureLimiter,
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
const TOO_MANY_REQUESTS_STATUS = 429;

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
  const failures = createAuthFailureLimiter();
  return new WebSocketServer({
    host: env.HOST,
    port: env.PORT,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
    ...(apiToken !== undefined
      ? {
          verifyClient: (info, done) => {
            const client = info.req.socket.remoteAddress ?? "unknown";
            if (failures.isBlocked(client)) {
              done(false, TOO_MANY_REQUESTS_STATUS, "Too many failed attempts");
              return;
            }
            const ok = isWsAuthorized(info.req.headers.authorization, apiToken);
            if (!ok) failures.recordFailure(client);
            done(ok, UNAUTHORIZED_STATUS, BAD_TOKEN_HINT);
          },
        }
      : {
          verifyClient: (info, done) =>
            done(
              isLoopbackOnlyRequest({
                origin: info.req.headers.origin,
                host: info.req.headers.host,
                secFetchSite: info.req.headers["sec-fetch-site"] as
                  | string
                  | undefined,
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
