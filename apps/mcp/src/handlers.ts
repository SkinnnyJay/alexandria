/**
 * MCP tool handlers — pure delegation to application use cases.
 *
 * @packageDocumentation
 */
import { ZodError } from "zod";
import type { z } from "zod";
import { createLogger } from "@alexandria/observability";
import {
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  approveAndCommit,
  rejectPatch,
  listPatches,
  reviewPatch,
  runLibrarian,
  runExperiment,
  answerQuestion,
  inferSourceKind,
  getSessionHistory,
  listPatchDecisions,
} from "@alexandria/application";
import type { ApproveAndCommitResult } from "@alexandria/application";
import { SourceDescriptor, PatchId } from "@alexandria/contracts";
import { ok, appError } from "@alexandria/errors";
import type { AppError } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import {
  SearchInput,
  IntakeInput,
  LibrarianInput,
  ApprovePatchInput,
  ReviewStatusInput,
  ShowPatchInput,
  RejectPatchInput,
  AnswerInput,
  AuditInput,
  ResearchInput,
} from "./schemas.js";

const logger = createLogger("mcp");

export type McpToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
};

/**
 * A failure the calling model can act on.
 *
 * The bare `error.message` string throws away `ErrorCode`, so an agent cannot
 * tell a policy denial from an internal fault and cannot decide whether to
 * retry. Everything the HTTP transport puts in its error body goes here too.
 */
function errorContent(error: AppError): McpToolResult {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ code: error.code, message: error.message }),
      },
    ],
  };
}

/**
 * Execute a named MCP tool against the container.
 */
export async function handleMcpTool(
  container: AlexandriaContainer,
  name: string,
  rawArgs: unknown,
): Promise<McpToolResult> {
  logger.info({ tool: name }, "tool invoked");

  try {
    switch (name) {
      case "alexandria/search": {
        const input = SearchInput.parse(rawArgs);
        const query = {
          query: input.query,
          topK: input.topK,
          vectorWeight: container.config.search.defaultVectorWeight,
          minScore: 0,
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.kinds !== undefined ? { kinds: input.kinds } : {}),
        };

        if (input.assembleContext) {
          const r = await withSession(
            container.sessions,
            "mcp",
            "alexandria/search",
            input,
            () => searchAndAssemble(query, { search: container.search }),
          );
          if (!r.ok) {
            return errorContent(r.error);
          }
          return {
            content: [
              {
                type: "text",
                text: r.value.contextText + "\n\n" + r.value.citationFooter,
              },
            ],
          };
        }

        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/search",
          input,
          () => searchKnowledge(query, { search: container.search }),
        );
        if (!r.ok) {
          return errorContent(r.error);
        }
        return {
          content: [{ type: "text", text: JSON.stringify(r.value, null, 2) }],
        };
      }

      case "alexandria/intake": {
        const input = IntakeInput.parse(rawArgs);
        const descriptor = SourceDescriptor.parse({
          kind: inferSourceKind(input.uri),
          uri: input.uri,
          trust: input.trust,
          ...(input.title !== undefined ? { title: input.title } : {}),
        });

        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/intake",
          input,
          () =>
            intakeSource(descriptor, {
              intake: container.intake,
              compiler: container.compiler,
              sources: container.sources,
              patches: container.patches,
              approvalMode: container.config.approvalMode,
              writer: container.writer,
              vault: container.vault,
              search: container.search,
              decisions: container.decisions,
            }),
          async (patch, sessionId) => {
            const sourceId = patch.sourceIds[0];
            if (sourceId !== undefined) {
              await container.sessions.appendEvent(sessionId, {
                kind: "source-acquired",
                sourceId,
                uri: input.uri,
              });
            }
            await container.sessions.appendEvent(sessionId, {
              kind: "patch-staged",
              patchId: patch.id,
              targetPath: patch.targetPath,
            });
          },
        );
        if (!r.ok) {
          return errorContent(r.error);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                patchId: r.value.id,
                path: r.value.targetPath,
                claims: r.value.claimIds.length,
                state: r.value.state,
              }),
            },
          ],
        };
      }

      case "alexandria/librarian": {
        const input = LibrarianInput.parse(rawArgs);
        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/librarian",
          input,
          () =>
            runLibrarian(
              {
                vault: container.vault,
                librarian: container.librarian,
                patches: container.patches,
                approvalMode: container.config.approvalMode,
                writer: container.writer,
                search: container.search,
                decisions: container.decisions,
              },
              { dryRun: input.dryRun, maxCandidates: input.maxCandidates },
            ),
        );
        if (!r.ok) {
          return errorContent(r.error);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                candidatesFound: r.value.candidatesFound,
                patchesGenerated: r.value.patchesGenerated,
                patchesSaved: r.value.patchesSaved,
                // A partial failure is part of the result, not an error: some
                // patches may already be in Git.
                skipped: r.value.skipped,
                saveErrors: r.value.saveErrors,
                dryRun: input.dryRun,
              }),
            },
          ],
        };
      }

      case "alexandria/patch:approve": {
        const input = ApprovePatchInput.parse(rawArgs);
        const idResult = PatchId.safeParse(input.patchId);
        if (!idResult.success) {
          return {
            isError: true,
            content: [
              { type: "text", text: `Invalid patch ID: ${input.patchId}` },
            ],
          };
        }

        type ApproveOutcome = {
          decisionId: string;
          patchId: z.infer<typeof PatchId>;
          commit: ApproveAndCommitResult["commit"];
        };

        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/patch:approve",
          input,
          async (sessionId): Promise<Result<ApproveOutcome>> => {
            const ar = await approveAndCommit(
              idResult.data,
              "human",
              input.reason,
              {
                patches: container.patches,
                writer: container.writer,
                vault: container.vault,
                search: container.search,
                decisions: container.decisions,
              },
              {
                sessionId,
                commit: input.autoCommit,
              },
            );
            if (!ar.ok) return ar;

            return ok({
              decisionId: ar.value.decision.id,
              patchId: idResult.data,
              commit: ar.value.commit,
            });
          },
          async (value, sessionId) => {
            await container.sessions.appendEvent(sessionId, {
              kind: "patch-approved",
              patchId: value.patchId,
              approver: "human",
            });
            if (value.commit.status === "committed") {
              await container.sessions.appendEvent(sessionId, {
                kind: "patch-committed",
                patchId: value.patchId,
                commitSha: value.commit.commitSha,
              });
            }
          },
        );
        if (!r.ok) {
          return errorContent(r.error);
        }
        const { commit } = r.value;
        const body = {
          approved: true,
          committed: commit.status === "committed",
          decisionId: r.value.decisionId,
          patchId: r.value.patchId,
          ...(commit.status === "committed"
            ? {
                commitSha: commit.commitSha,
                ...(commit.indexWarning !== undefined
                  ? { indexWarning: commit.indexWarning }
                  : {}),
              }
            : {}),
          ...(commit.status === "failed"
            ? { warning: commit.error.message }
            : {}),
        };
        if (commit.status === "committed" && commit.indexWarning) {
          logger.warn(
            { warning: commit.indexWarning },
            "commit succeeded with index warning",
          );
        }
        if (commit.status === "failed") {
          logger.warn(
            { warning: commit.error.message },
            "approved but commit failed (partial)",
          );
        }
        return { content: [{ type: "text", text: JSON.stringify(body) }] };
      }

      case "alexandria/patch:reject": {
        const input = RejectPatchInput.parse(rawArgs);
        const idResult = PatchId.safeParse(input.patchId);
        if (!idResult.success) {
          return {
            isError: true,
            content: [
              { type: "text", text: `Invalid patch ID: ${input.patchId}` },
            ],
          };
        }
        const rr = await withSession(
          container.sessions,
          "mcp",
          "alexandria/patch:reject",
          input,
          (sessionId) =>
            rejectPatch(
              idResult.data,
              "human",
              input.reason,
              {
                patches: container.patches,
                saveDecision: (d) => container.decisions.save(d),
              },
              { sessionId },
            ),
          async (_decision, sessionId) => {
            await container.sessions.appendEvent(sessionId, {
              kind: "patch-rejected",
              patchId: idResult.data,
              reason: input.reason,
            });
          },
        );
        if (!rr.ok) {
          return errorContent(rr.error);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({ rejected: true, decisionId: rr.value.id }),
            },
          ],
        };
      }

      case "alexandria/answer": {
        const input = AnswerInput.parse(rawArgs);
        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/answer",
          input,
          () =>
            answerQuestion(
              input.question,
              {
                search: container.search,
                ...(container.llm !== undefined ? { llm: container.llm } : {}),
              },
              {
                topK: input.topK ?? container.config.search.defaultTopK,
                vectorWeight: container.config.search.defaultVectorWeight,
              },
              { model: container.config.llm.model },
            ),
        );
        if (!r.ok) {
          return errorContent(r.error);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                answer: r.value.answer,
                citations: r.value.citations,
                mode: r.value.mode,
              }),
            },
          ],
        };
      }

      case "alexandria/patch:show": {
        const input = ShowPatchInput.parse(rawArgs);
        const idResult = PatchId.safeParse(input.patchId);
        if (!idResult.success) {
          return {
            isError: true,
            content: [
              { type: "text", text: `Invalid patch ID: ${input.patchId}` },
            ],
          };
        }

        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/patch:show",
          rawArgs,
          () =>
            reviewPatch(idResult.data, {
              patches: container.patches,
              vault: container.vault,
            }),
        );
        if (!r.ok) return errorContent(r.error);

        const { patch: p, diff, targetExists } = r.value;
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                id: p.id,
                op: p.op,
                state: p.state,
                phase: p.phase,
                targetPath: p.targetPath,
                rationale: p.rationale,
                diff,
                targetExists,
                ...(p.commitSha !== undefined
                  ? { commitSha: p.commitSha }
                  : {}),
                ...(input.includeContent
                  ? { proposedContent: p.proposedContent }
                  : {}),
              }),
            },
          ],
        };
      }

      case "alexandria/review-status": {
        const input = ReviewStatusInput.parse(rawArgs);
        const listed = await withSession(
          container.sessions,
          "mcp",
          "alexandria/review-status",
          rawArgs,
          () => listPatches({ patches: container.patches }, input.state),
        );
        if (!listed.ok) {
          return errorContent(listed.error);
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                state: input.state,
                count: listed.value.length,
                patches: listed.value.map((p) => ({
                  id: p.id,
                  path: p.targetPath,
                  op: p.op,
                  state: p.state,
                })),
              }),
            },
          ],
        };
      }

      case "alexandria/audit": {
        const input = AuditInput.parse(rawArgs);

        if (input.patchId !== undefined) {
          const idResult = PatchId.safeParse(input.patchId);
          if (!idResult.success) {
            return {
              isError: true,
              content: [
                { type: "text", text: `Invalid patch ID: ${input.patchId}` },
              ],
            };
          }
          const r = await withSession(
            container.sessions,
            "mcp",
            "alexandria/audit",
            input,
            () =>
              listPatchDecisions(idResult.data, {
                decisions: container.decisions,
              }),
          );
          if (!r.ok) {
            return errorContent(r.error);
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { patchId: idResult.data, decisions: r.value },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        if (input.sessionId !== undefined) {
          const sessionId = input.sessionId;
          const r = await withSession(
            container.sessions,
            "mcp",
            "alexandria/audit",
            input,
            () =>
              getSessionHistory(sessionId, { sessions: container.sessions }),
          );
          if (!r.ok) {
            return errorContent(r.error);
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  { session: r.value.session, events: r.value.events },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Provide exactly one of sessionId or patchId",
            },
          ],
        };
      }

      case "alexandria/research": {
        const input = ResearchInput.parse(rawArgs);
        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/research",
          input,
          () =>
            runExperiment(
              {
                name: input.name,
                description: input.description,
                image: input.image,
                ...(input.env !== undefined ? { env: input.env } : {}),
                ...(input.volumes !== undefined
                  ? { volumes: input.volumes }
                  : {}),
                ...(input.timeoutMs !== undefined
                  ? { timeoutMs: input.timeoutMs }
                  : {}),
              },
              { research: container.research, patches: container.patches },
            ),
        );
        if (!r.ok) {
          return errorContent(r.error);
        }

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                runId: r.value.run.id,
                status: r.value.run.status,
                metricsCount: r.value.run.metrics.length,
                metrics: r.value.run.metrics,
                wikiPatchId: r.value.patch.id,
              }),
            },
          ],
        };
      }

      default:
        return errorContent(
          appError("NOT_IMPLEMENTED", `Unknown tool: ${name}`),
        );
    }
  } catch (e: unknown) {
    // Every `XxxInput.parse` in the switch throws a ZodError on bad arguments.
    // Reporting that as an internal fault tells a calling model to retry a
    // request that will never succeed; it needs to know it sent bad input.
    if (e instanceof ZodError) {
      logger.warn({ tool: name, issues: e.issues }, "tool input rejected");
      return errorContent(
        appError(
          "VALIDATION_FAILED",
          `Invalid arguments for ${name}: ${e.issues
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; ")}`,
        ),
      );
    }
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ tool: name, error: msg }, "tool execution error");
    return errorContent(appError("INTERNAL_ERROR", msg));
  }
}
