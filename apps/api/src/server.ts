/**
 * Hono HTTP app — thin JSON transport over application use cases.
 *
 * @packageDocumentation
 */
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AlexandriaConfig } from "@alexandria/config";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { AppError, ErrorCode } from "@alexandria/errors";
import {
  intakeSource,
  searchKnowledge,
  answerQuestion,
  approveAndCommit,
  rejectPatch,
  runLibrarian,
  inferSourceKind,
} from "@alexandria/application";
import {
  SourceDescriptor,
  PatchId,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
} from "@alexandria/contracts";

function httpStatus(code: ErrorCode): ContentfulStatusCode {
  switch (code) {
    case "PAGE_NOT_FOUND":
    case "SOURCE_NOT_FOUND":
    case "SESSION_NOT_FOUND":
    case "VAULT_NOT_FOUND":
      return 404;
    case "NOT_IMPLEMENTED":
      return 501;
    case "POLICY_CAPABILITY_DENIED":
    case "PLUGIN_CAPABILITY_DENIED":
    case "APPROVAL_REQUIRED":
    case "NETWORK_SSRF_BLOCKED":
    case "NETWORK_REDIRECT_BLOCKED":
      return 403;
    case "PATCH_INVALID":
    case "PAGE_VALIDATION_FAILED":
    case "SOURCE_UNSUPPORTED_TYPE":
    case "SOURCE_TOO_LARGE":
    case "VAULT_PATH_VIOLATION":
    case "RESEARCH_SPEC_INVALID":
    case "PATCH_APPROVAL_REQUIRED":
    case "PATCH_CONFLICT":
      return 400;
    case "SOURCE_FETCH_FAILED":
    case "NETWORK_FETCH_FAILED":
    case "NETWORK_TIMEOUT":
      return 502;
    case "LLM_BUDGET_EXCEEDED":
    case "WORKFLOW_BUDGET_EXCEEDED":
    case "RATE_LIMITED":
      return 429;
    default:
      return 500;
  }
}

function errorBody(error: AppError) {
  return { error: { code: error.code, message: error.message } };
}

/** Simple in-memory rate limit for intake (per process). */
function createIntakeRateLimiter(maxPerMinute: number) {
  const hits: number[] = [];
  return (): boolean => {
    const now = Date.now();
    while (hits.length > 0 && now - hits[0]! > 60_000) hits.shift();
    if (hits.length >= maxPerMinute) return false;
    hits.push(now);
    return true;
  };
}

export interface CreateAppOptions {
  /** Bearer token required when set (Sprint D1). */
  apiToken?: string;
  /** Max intake POSTs per minute (default 30). */
  intakeRateLimitPerMinute?: number;
}

export function createApp(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  options: CreateAppOptions = {},
): Hono {
  const app = new Hono();
  const allowIntake = createIntakeRateLimiter(
    options.intakeRateLimitPerMinute ?? 30,
  );

  if (options.apiToken !== undefined) {
    app.use("*", async (c, next) => {
      if (c.req.path === "/health") return next();
      const auth = c.req.header("authorization") ?? "";
      const expected = `Bearer ${options.apiToken}`;
      if (auth !== expected) {
        return c.json(
          errorBody({ code: "POLICY_CAPABILITY_DENIED", message: "Unauthorized" }),
          401,
        );
      }
      return next();
    });
  }

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/intake", async (c) => {
    if (!allowIntake()) {
      return c.json(
        errorBody({
          code: "RATE_LIMITED",
          message: "Intake rate limit exceeded",
        }),
        429,
      );
    }

    let body: { uri?: string; trust?: string; title?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        errorBody({ code: "INTERNAL_ERROR", message: "Invalid JSON body" }),
        400,
      );
    }
    if (!body.uri || typeof body.uri !== "string") {
      return c.json(
        errorBody({ code: "INTERNAL_ERROR", message: "uri is required" }),
        400,
      );
    }

    const parsed = SourceDescriptor.safeParse({
      kind: inferSourceKind(body.uri),
      uri: body.uri,
      trust: body.trust ?? "standard",
      ...(body.title !== undefined ? { title: body.title } : {}),
    });
    if (!parsed.success) {
      return c.json(
        errorBody({
          code: "SOURCE_UNSUPPORTED_TYPE",
          message: parsed.error.issues[0]?.message ?? "Invalid source descriptor",
        }),
        400,
      );
    }

    const result = await withSession(
      container.sessions,
      "api",
      "POST /intake",
      body,
      () =>
        intakeSource(parsed.data, {
          intake: container.intake,
          compiler: container.compiler,
          sources: container.sources,
          patches: container.patches,
          approvalMode: config.approvalMode,
        }),
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value, 201);
  });

  app.get("/search", async (c) => {
    const q = c.req.query("q") ?? "";
    const topKRaw = c.req.query("topK");
    const topK = topKRaw ? parseInt(topKRaw, 10) : config.search.defaultTopK;
    if (!Number.isFinite(topK) || topK < 1) {
      return c.json(
        errorBody({ code: "INTERNAL_ERROR", message: "topK must be a positive integer" }),
        400,
      );
    }

    const result = await withSession(
      container.sessions,
      "api",
      "GET /search",
      { q, topK },
      () =>
        searchKnowledge(
          {
            query: q,
            topK,
            vectorWeight: config.search.defaultVectorWeight,
            minScore: 0,
          },
          { search: container.search },
        ),
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value);
  });

  app.post("/answer", async (c) => {
    let body: { question?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json(
        errorBody({ code: "INTERNAL_ERROR", message: "Invalid JSON body" }),
        400,
      );
    }
    if (!body.question || typeof body.question !== "string") {
      return c.json(
        errorBody({ code: "INTERNAL_ERROR", message: "question is required" }),
        400,
      );
    }

    const result = await withSession(
      container.sessions,
      "api",
      "POST /answer",
      body,
      () =>
        answerQuestion(
          body.question!,
          {
            search: container.search,
            ...(container.llm !== undefined ? { llm: container.llm } : {}),
          },
          {
            topK: config.search.defaultTopK,
            vectorWeight: config.search.defaultVectorWeight,
          },
          { model: config.llm.model },
        ),
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value);
  });

  app.post("/patches/:id/approve", async (c) => {
    const idParsed = PatchId.safeParse(c.req.param("id"));
    if (!idParsed.success) {
      return c.json(
        errorBody({ code: "PATCH_INVALID", message: "Invalid patch ID" }),
        400,
      );
    }

    const result = await withSession(
      container.sessions,
      "api",
      "POST /patches/approve",
      { patchId: idParsed.data },
      async (sessionId) =>
        approveAndCommit(
          idParsed.data,
          "human",
          "api approval",
          {
            patches: container.patches,
            writer: container.writer,
            vault: container.vault,
            search: container.search,
            decisions: container.decisions,
          },
          { sessionId, commit: true },
        ),
      async (value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-approved",
          patchId: idParsed.data,
          approver: "human",
        });
        if (value.committed) {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-committed",
            patchId: idParsed.data,
            commitSha: value.commitSha,
          });
        }
      },
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    if (!result.value.committed) {
      return c.json(
        {
          approved: true,
          committed: false,
          decisionId: result.value.decision.id,
          warning: result.value.commitError,
        },
        409,
      );
    }
    return c.json({
      approved: true,
      committed: true,
      decisionId: result.value.decision.id,
      commitSha: result.value.commitSha,
      ...(result.value.indexWarning !== undefined
        ? { indexWarning: result.value.indexWarning }
        : {}),
    });
  });

  app.post("/patches/:id/reject", async (c) => {
    const idParsed = PatchId.safeParse(c.req.param("id"));
    if (!idParsed.success) {
      return c.json(
        errorBody({ code: "PATCH_INVALID", message: "Invalid patch ID" }),
        400,
      );
    }

    let body: { reason?: string } = {};
    try {
      body = await c.req.json();
    } catch {
      // optional body
    }

    const result = await withSession(
      container.sessions,
      "api",
      "POST /patches/reject",
      { patchId: idParsed.data, reason: body.reason },
      (sessionId) =>
        rejectPatch(
          idParsed.data,
          "human",
          body.reason ?? "api rejection",
          {
            patches: container.patches,
            saveDecision: (d) => container.decisions.save(d),
          },
          { sessionId },
        ),
      async (_value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-rejected",
          patchId: idParsed.data,
          reason: body.reason ?? "api rejection",
        });
      },
    );
    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value);
  });

  app.post("/librarian/run", async (c) => {
    let body: { dryRun?: boolean; maxCandidates?: number } = {};
    try {
      body = await c.req.json();
    } catch {
      // empty body ok
    }

    const result = await withSession(
      container.sessions,
      "api",
      "POST /librarian/run",
      body,
      () =>
        runLibrarian(
          {
            vault: container.vault,
            librarian: container.librarian,
            patches: container.patches,
            approvalMode: config.approvalMode,
          },
          {
            ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
            maxCandidates: body.maxCandidates ?? DEFAULT_LIBRARIAN_MAX_CANDIDATES,
          },
        ),
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value);
  });

  return app;
}
