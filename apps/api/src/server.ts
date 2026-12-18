/**
 * Hono HTTP app — thin JSON transport over application use cases.
 *
 * @packageDocumentation
 */
import type { AlexandriaConfig } from "@alexandria/config";
import { ErrorCode } from "@alexandria/errors";
import type { AlexandriaContainer } from "@alexandria/runtime";
import {
  BAD_TOKEN_HINT,
  TOKEN_REQUIRED_HINT,
  isBearerAuthorized as sharedIsBearerAuthorized,
  isLoopbackOnlyRequest,
} from "@alexandria/runtime";
import { Hono } from "hono";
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

function requireToken(app: Hono, apiToken: string): void {
  app.use("*", async (c, next) => {
    if (c.req.path === HEALTH_PATH) return next();
    if (!isBearerAuthorized(c.req.header("authorization"), apiToken)) {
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
  if (options.apiToken !== undefined) requireToken(app, options.apiToken);
  else requireLocalClient(app);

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
