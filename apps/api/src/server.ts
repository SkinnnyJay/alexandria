/**
 * Hono HTTP app — thin JSON transport over application use cases.
 *
 * @packageDocumentation
 */
import type { AlexandriaConfig } from "@alexandria/config";
import { ErrorCode } from "@alexandria/errors";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { MAX_HTTP_BODY_BYTES } from "@alexandria/contracts";
import {
  BAD_TOKEN_HINT,
  createAuthFailureLimiter,
  TOKEN_REQUIRED_HINT,
  isBearerAuthorized as sharedIsBearerAuthorized,
  isLoopbackOnlyRequest,
} from "@alexandria/runtime";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTP_STATUS, refuse } from "./http.js";
import { createRateLimiter } from "./rate-limit.js";
import { answerHandler } from "./routes/answer.js";
import { approvePatchHandler } from "./routes/approve.js";
import { intakeHandler } from "./routes/intake.js";
import { librarianHandler } from "./routes/librarian.js";
import { listPatchesHandler, showPatchHandler } from "./routes/patches.js";
import { rejectPatchHandler } from "./routes/reject.js";
import { searchHandler } from "./routes/search.js";

const DEFAULT_INTAKES_PER_MINUTE = 30;
const HEALTH_PATH = "/health";

export interface CreateAppOptions {
  /** Bearer token required when set. */
  apiToken?: string;
  /** Max intake POSTs per minute (default 30). */
  intakeRateLimitPerMinute?: number;
}

/**
 * Compare complete bearer credentials without exposing a prefix timing oracle.
 * Delegates to the shared guard in @alexandria/runtime so the HTTP and WS
 * transports cannot drift apart on credential handling.
 */
export function isBearerAuthorized(
  authorization: string | undefined,
  apiToken: string,
): boolean {
  return sharedIsBearerAuthorized(authorization, apiToken);
}

/** The peer address, or one shared bucket when the runtime does not expose it. */
function clientOf(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    return "unknown";
  }
}

function requireToken(app: Hono, apiToken: string): void {
  const failures = createAuthFailureLimiter();
  app.use("*", async (c, next) => {
    if (c.req.path === HEALTH_PATH) return next();
    const client = clientOf(c);
    if (failures.isBlocked(client)) {
      return refuse(
        c,
        ErrorCode.enum.POLICY_CAPABILITY_DENIED,
        "Too many failed authentication attempts; try again later",
        HTTP_STATUS.tooManyRequests,
      );
    }
    if (!isBearerAuthorized(c.req.header("authorization"), apiToken)) {
      failures.recordFailure(client);
      return refuse(
        c,
        ErrorCode.enum.POLICY_CAPABILITY_DENIED,
        BAD_TOKEN_HINT,
        HTTP_STATUS.unauthorized,
      );
    }
    return next();
  });
}

/** Without a token, only local clients may call the API, never a web page. */
function requireLocalClient(app: Hono): void {
  app.use("*", async (c, next) => {
    if (c.req.path === HEALTH_PATH) return next();
    const local = isLoopbackOnlyRequest({
      origin: c.req.header("origin"),
      host: c.req.header("host"),
      secFetchSite: c.req.header("sec-fetch-site"),
    });
    if (!local) {
      return refuse(
        c,
        ErrorCode.enum.POLICY_CAPABILITY_DENIED,
        TOKEN_REQUIRED_HINT,
        HTTP_STATUS.forbidden,
      );
    }
    return next();
  });
}

const DECISION_ROUTE = /^\/patches\/[^/]+\/(approve|reject)$/;

/**
 * In human mode a tokenless call proves nothing about who is calling, yet the
 * decision is recorded as a person's. Require the token for those routes.
 */
function requireTokenForDecisions(app: Hono): void {
  app.use("*", async (c, next) => {
    if (c.req.method === "POST" && DECISION_ROUTE.test(c.req.path)) {
      return refuse(
        c,
        ErrorCode.enum.POLICY_CAPABILITY_DENIED,
        'approvalMode is "human": set ALEX_API_TOKEN to approve or reject ' +
          "over HTTP, or use `alex patch:approve` on the command line",
        HTTP_STATUS.forbidden,
      );
    }
    return next();
  });
}

function tooLarge(c: Context): Response {
  return c.json(
    { error: `Request body exceeds ${MAX_HTTP_BODY_BYTES} bytes` },
    HTTP_STATUS.payloadTooLarge,
  );
}

export function createApp(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  options: CreateAppOptions = {},
): Hono {
  const app = new Hono();
  const context = { container, config };
  const allowIntake = createRateLimiter(
    options.intakeRateLimitPerMinute ?? DEFAULT_INTAKES_PER_MINUTE,
  );
  app.use("*", bodyLimit({ maxSize: MAX_HTTP_BODY_BYTES, onError: tooLarge }));
  if (options.apiToken !== undefined) requireToken(app, options.apiToken);
  else {
    requireLocalClient(app);
    if (config.approvalMode === "human") requireTokenForDecisions(app);
  }

  app.get("/health", (c) => c.json({ ok: true }));
  app.post("/intake", intakeHandler(context, allowIntake));
  app.get("/search", searchHandler(context));
  app.post("/answer", answerHandler(context));
  app.get("/patches", listPatchesHandler(context));
  app.get("/patches/:id", showPatchHandler(context));
  app.post("/patches/:id/approve", approvePatchHandler(context));
  app.post("/patches/:id/reject", rejectPatchHandler(context));
  app.post("/librarian/run", librarianHandler(context));
  return app;
}
