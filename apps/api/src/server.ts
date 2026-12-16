/**
 * Hono HTTP app — thin JSON transport over application use cases.
 *
 * @packageDocumentation
 */
import { ErrorCode } from "@alexandria/errors";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  withSession,
  isBearerAuthorized as sharedIsBearerAuthorized,
} from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { AppError } from "@alexandria/errors";
import {
  intakeSource,
  searchKnowledge,
  answerQuestion,
  approveAndCommit,
  rejectPatch,
  runLibrarian,
  inferSourceKind,
  listPatches,
  reviewPatch,
} from "@alexandria/application";
import {
  SourceDescriptor,
  PatchId,
  KnowledgeState,
  PageKind,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
} from "@alexandria/contracts";

function httpStatus(code: ErrorCode): ContentfulStatusCode {
  switch (code) {
    case ErrorCode.enum.PAGE_NOT_FOUND:
    case ErrorCode.enum.SOURCE_NOT_FOUND:
    case ErrorCode.enum.SESSION_NOT_FOUND:
    case ErrorCode.enum.CLAIM_NOT_FOUND:
      return 404;
    case ErrorCode.enum.NOT_IMPLEMENTED:
      return 501;
    case ErrorCode.enum.POLICY_CAPABILITY_DENIED:
    case ErrorCode.enum.PLUGIN_CAPABILITY_DENIED:
    case ErrorCode.enum.NETWORK_SSRF_BLOCKED:
      return 403;
    case ErrorCode.enum.PATCH_INVALID:
    case ErrorCode.enum.PAGE_VALIDATION_FAILED:
    case ErrorCode.enum.SOURCE_UNSUPPORTED_TYPE:
    case ErrorCode.enum.SOURCE_TOO_LARGE:
    case ErrorCode.enum.VAULT_PATH_VIOLATION:
    case ErrorCode.enum.VALIDATION_FAILED:
      return 400;
    case ErrorCode.enum.PATCH_APPROVAL_REQUIRED:
    case ErrorCode.enum.PATCH_CONFLICT:
    case ErrorCode.enum.VAULT_COMMIT_CONFLICT:
    case ErrorCode.enum.VAULT_LOCK_TIMEOUT:
      return 409;
    case ErrorCode.enum.SOURCE_FETCH_FAILED:
    case ErrorCode.enum.NETWORK_FETCH_FAILED:
    case ErrorCode.enum.NETWORK_TIMEOUT:
      return 502;
    case ErrorCode.enum.LLM_BUDGET_EXCEEDED:
    case ErrorCode.enum.WORKFLOW_BUDGET_EXCEEDED:
    case ErrorCode.enum.RATE_LIMITED:
      return 429;
    default:
      return 500;
  }
}

function errorBody(error: AppError) {
  return { error: { code: error.code, message: error.message } };
}

function createIntakeRateLimiter(maxPerMinute: number) {
  const hits: number[] = [];
  return (): boolean => {
    const now = Date.now();
    while (hits.length > 0) {
      const oldest = hits[0];
      if (oldest === undefined || now - oldest <= 60_000) break;
      hits.shift();
    }
    if (hits.length >= maxPerMinute) return false;
    hits.push(now);
    return true;
  };
}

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

export function createApp(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  options: CreateAppOptions = {},
): Hono {
  const app = new Hono();
  const allowIntake = createIntakeRateLimiter(
    options.intakeRateLimitPerMinute ?? 30,
  );

  const { apiToken } = options;
  if (apiToken !== undefined) {
    app.use("*", async (c, next) => {
      if (c.req.path === "/health") return next();
      if (!isBearerAuthorized(c.req.header("authorization"), apiToken)) {
        return c.json(
          errorBody({
            code: ErrorCode.enum.POLICY_CAPABILITY_DENIED,
            message: "Unauthorized",
          }),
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
          code: ErrorCode.enum.RATE_LIMITED,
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
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: "Invalid JSON body",
        }),
        400,
      );
    }
    if (!body.uri || typeof body.uri !== "string") {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: "uri is required",
        }),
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
          code: ErrorCode.enum.SOURCE_UNSUPPORTED_TYPE,
          message:
            parsed.error.issues[0]?.message ?? "Invalid source descriptor",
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
          writer: container.writer,
          vault: container.vault,
          search: container.search,
          decisions: container.decisions,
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
    const topK = topKRaw ? Number(topKRaw) : config.search.defaultTopK;
    if (q.trim().length === 0 || q.length > MAX_SEARCH_QUERY_CHARS) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: `q must contain 1-${MAX_SEARCH_QUERY_CHARS} characters`,
        }),
        400,
      );
    }
    if (!Number.isInteger(topK) || topK < 1 || topK > MAX_SEARCH_TOP_K) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: `topK must be an integer from 1 to ${MAX_SEARCH_TOP_K}`,
        }),
        400,
      );
    }

    const tags = c.req.queries("tag") ?? [];
    const kindParams = c.req.queries("kind") ?? [];
    const parsedKinds = kindParams.map((k) => PageKind.safeParse(k));
    if (parsedKinds.some((k) => !k.success)) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: `kind must be one of: ${PageKind.options.join(", ")}`,
        }),
        400,
      );
    }
    const kinds = parsedKinds.flatMap((k) => (k.success ? [k.data] : []));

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
            ...(tags.length > 0 ? { tags } : {}),
            ...(kinds.length > 0 ? { kinds } : {}),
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
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: "Invalid JSON body",
        }),
        400,
      );
    }
    if (!body.question || typeof body.question !== "string") {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: "question is required",
        }),
        400,
      );
    }
    const question = body.question;

    const result = await withSession(
      container.sessions,
      "api",
      "POST /answer",
      body,
      () =>
        answerQuestion(
          question,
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

  app.get("/patches", async (c) => {
    const stateParam = c.req.query("state") ?? "staged";
    const state = KnowledgeState.safeParse(stateParam);
    if (!state.success) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.PATCH_INVALID,
          message: `Invalid state ${stateParam}. Expected one of: ${KnowledgeState.options.join(", ")}`,
        }),
        400,
      );
    }

    const result = await listPatches(
      { patches: container.patches },
      state.data,
    );
    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json({ patches: result.value });
  });

  app.get("/patches/:id", async (c) => {
    const idParsed = PatchId.safeParse(c.req.param("id"));
    if (!idParsed.success) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.PATCH_INVALID,
          message: "Invalid patch ID",
        }),
        400,
      );
    }

    // Diff is computed against the vault's current bytes; a stored diff would go stale.
    const result = await reviewPatch(idParsed.data, {
      patches: container.patches,
      vault: container.vault,
    });
    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    return c.json(result.value);
  });

  app.post("/patches/:id/approve", async (c) => {
    const idParsed = PatchId.safeParse(c.req.param("id"));
    if (!idParsed.success) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.PATCH_INVALID,
          message: "Invalid patch ID",
        }),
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
        if (value.commit.status === "committed") {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-committed",
            patchId: idParsed.data,
            commitSha: value.commit.commitSha,
          });
        }
      },
    );

    if (!result.ok) {
      return c.json(errorBody(result.error), httpStatus(result.error.code));
    }
    const { commit } = result.value;
    if (commit.status === "failed") {
      return c.json(
        {
          approved: true,
          committed: false,
          decisionId: result.value.decision.id,
          warning: commit.error.message,
        },
        409,
      );
    }
    if (commit.status === "skipped") {
      return c.json({
        approved: true,
        committed: false,
        decisionId: result.value.decision.id,
      });
    }
    return c.json({
      approved: true,
      committed: true,
      decisionId: result.value.decision.id,
      commitSha: commit.commitSha,
      ...(commit.indexWarning !== undefined
        ? { indexWarning: commit.indexWarning }
        : {}),
    });
  });

  app.post("/patches/:id/reject", async (c) => {
    const idParsed = PatchId.safeParse(c.req.param("id"));
    if (!idParsed.success) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.PATCH_INVALID,
          message: "Invalid patch ID",
        }),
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
    // No body means defaults. A body that cannot be read must not mean a real run,
    // and a dryRun of "true" or 1 would be half-honoured downstream.
    const text = await c.req.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text.trim() === "" ? "{}" : text);
    } catch {
      // refused below
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      ("dryRun" in parsed && typeof parsed.dryRun !== "boolean")
    ) {
      return c.json(
        errorBody({
          code: ErrorCode.enum.VALIDATION_FAILED,
          message: "Body must be an object and dryRun a boolean",
        }),
        400,
      );
    }
    const body = parsed as { dryRun?: boolean; maxCandidates?: number };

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
            writer: container.writer,
            search: container.search,
            decisions: container.decisions,
          },
          {
            ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
            maxCandidates:
              body.maxCandidates ?? DEFAULT_LIBRARIAN_MAX_CANDIDATES,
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
