/**
 * MCP tool handlers — pure delegation to application use cases.
 *
 * @packageDocumentation
 */
import type { z } from "zod";
import { createLogger } from "@alexandria/observability";
import {
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  approveAndCommit,
  rejectPatch,
  runLibrarian,
  runExperiment,
  answerQuestion,
  inferSourceKind,
} from "@alexandria/application";
import { SourceDescriptor, PatchId } from "@alexandria/contracts";
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import {
  SearchInput,
  IntakeInput,
  LibrarianInput,
  ApprovePatchInput,
  RejectPatchInput,
  AnswerInput,
  ResearchInput,
} from "./schemas.js";

const logger = createLogger("mcp");

export type McpToolResult = {
  isError?: boolean;
  content: Array<{ type: "text"; text: string }>;
};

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
            return { isError: true, content: [{ type: "text", text: r.error.message }] };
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
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
        }
        return { content: [{ type: "text", text: JSON.stringify(r.value, null, 2) }] };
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
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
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
              },
              { dryRun: input.dryRun, maxCandidates: input.maxCandidates },
            ),
        );
        if (!r.ok) {
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                candidatesFound: r.value.candidatesFound,
                patchesGenerated: r.value.patchesGenerated,
                patchesSaved: r.value.patchesSaved,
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
            content: [{ type: "text", text: `Invalid patch ID: ${input.patchId}` }],
          };
        }

        type ApproveOutcome =
          | {
              approved: true;
              committed: false;
              decisionId: string;
              patchId: z.infer<typeof PatchId>;
              warning?: string;
            }
          | {
              approved: true;
              committed: true;
              decisionId: string;
              patchId: z.infer<typeof PatchId>;
              commitSha: string;
              indexWarning?: string;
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

            if (!ar.value.committed) {
              return ok({
                approved: true,
                committed: false,
                decisionId: ar.value.decision.id,
                patchId: idResult.data,
                ...(ar.value.commitError !== "commit skipped"
                  ? { warning: ar.value.commitError }
                  : {}),
              });
            }

            return ok({
              approved: true,
              committed: true,
              decisionId: ar.value.decision.id,
              patchId: idResult.data,
              commitSha: ar.value.commitSha,
              ...(ar.value.indexWarning !== undefined
                ? { indexWarning: ar.value.indexWarning }
                : {}),
            });
          },
          async (value, sessionId) => {
            await container.sessions.appendEvent(sessionId, {
              kind: "patch-approved",
              patchId: value.patchId,
              approver: "human",
            });
            if (value.committed) {
              await container.sessions.appendEvent(sessionId, {
                kind: "patch-committed",
                patchId: value.patchId,
                commitSha: value.commitSha,
              });
            }
          },
        );
        if (!r.ok) {
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
        }
        if ("indexWarning" in r.value && r.value.indexWarning) {
          logger.warn(
            { warning: r.value.indexWarning },
            "commit succeeded with index warning",
          );
        }
        if ("warning" in r.value && r.value.warning) {
          logger.warn(
            { warning: r.value.warning },
            "approved but commit failed (partial)",
          );
        }
        return { content: [{ type: "text", text: JSON.stringify(r.value) }] };
      }

      case "alexandria/patch:reject": {
        const input = RejectPatchInput.parse(rawArgs);
        const idResult = PatchId.safeParse(input.patchId);
        if (!idResult.success) {
          return {
            isError: true,
            content: [{ type: "text", text: `Invalid patch ID: ${input.patchId}` }],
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
          return { isError: true, content: [{ type: "text", text: rr.error.message }] };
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
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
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

      case "alexandria/review-status": {
        const staged = await container.patches.listPatchesByState("staged");
        if (!staged.ok) {
          return { isError: true, content: [{ type: "text", text: staged.error.message }] };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                stagedCount: staged.value.length,
                patches: staged.value.map((p) => ({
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

      case "alexandria/research": {
        const input = ResearchInput.parse(rawArgs);
        const r = await withSession(
          container.sessions,
          "mcp",
          "alexandria/research",
          input,
          () =>
            runExperiment(
              { name: input.name, description: input.description, image: input.image },
              { research: container.research, patches: container.patches },
            ),
        );
        if (!r.ok) {
          return { isError: true, content: [{ type: "text", text: r.error.message }] };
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
        return {
          isError: true,
          content: [{ type: "text", text: `Unknown tool: ${name}` }],
        };
    }
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    logger.error({ tool: name, error: msg }, "tool execution error");
    return { isError: true, content: [{ type: "text", text: `Internal error: ${msg}` }] };
  }
}
