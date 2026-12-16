/**
 * LLM-backed compiler: uses a language model to extract evidence, claims, and generate patches.
 *
 * Falls back to OfflineCompiler behavior for evidence extraction (chunking is deterministic).
 * LLM is used for claim extraction and patch generation, which are judgment-intensive.
 *
 * @packageDocumentation
 */
import type {
  Claim,
  Evidence,
  KnowledgePage,
  KnowledgePatch,
  SourceRevision,
} from "@alexandria/contracts";
import { PatchOp, WorkflowRunStatus } from "@alexandria/contracts";
import {
  GitLifecyclePhase,
  KnowledgeState,
  newPatchId,
} from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import { extractClaimItems } from "./llm/claim-parser.js";
import { toClaims } from "./llm/claims.js";
import type { ModelInvoke, WorkflowRunSink } from "./llm/model-run.js";
import { finishRun, newWorkflowRun, runModelStep } from "./llm/model-run.js";
import {
  CLAIMS_SYSTEM_PROMPT,
  claimsPrompt,
  PAGE_SYSTEM_PROMPT,
  pagePrompt,
} from "./llm/prompts.js";
import { stampProvenance } from "./llm/provenance.js";
import { OfflineCompiler } from "./offline-compiler.js";
import type { CompilerPort, PatchHints } from "./types.js";

export type { WorkflowRunSink } from "./llm/model-run.js";

const CLAIMS_MAX_TOKENS = 2_048;
const CLAIMS_TEMPERATURE = 0.1;
const PAGE_MAX_TOKENS = 4_096;
const PAGE_TEMPERATURE = 0.2;
/** Length of the `kp_` prefix on a patch id. */
const PATCH_PREFIX_LENGTH = 3;

interface PatchPlan {
  claims: Claim[];
  existingPage: KnowledgePage | undefined;
  hints: PatchHints | undefined;
  patchId: KnowledgePatch["id"];
  targetPath: string;
  now: string;
}

function toPatch(
  plan: PatchPlan,
  proposedContent: string,
  workflowRunId: KnowledgePatch["workflowRunId"],
): KnowledgePatch {
  const { claims, existingPage, hints, patchId, targetPath, now } = plan;
  return {
    id: patchId,
    schemaVersion: 1 as const,
    op: existingPage ? PatchOp.enum.update : PatchOp.enum.create,
    state: KnowledgeState.enum.staged,
    phase: GitLifecyclePhase.enum.compile,
    targetPath,
    proposedContent,
    rationale: `LLM synthesized ${claims.length} claim(s) into a knowledge page`,
    sourceIds: hints?.sourceIds ?? [],
    claimIds: claims.map((c) => c.id),
    workflowRunId,
    createdAt: now,
    updatedAt: now,
    ...(existingPage ? { targetPageId: existingPage.id } : {}),
  };
}

export class LlmCompiler implements CompilerPort {
  private readonly offline = new OfflineCompiler();

  constructor(
    private readonly invoke: ModelInvoke,
    private readonly model: string,
    private readonly budgetUsd: number = 0,
    private readonly onRunComplete?: WorkflowRunSink,
  ) {
    if (!model || model.trim().length === 0) {
      throw new Error("LlmCompiler requires an explicit model id from config");
    }
  }

  /**
   * Evidence extraction uses chunking (offline) — it's deterministic and cheap.
   * The LLM doesn't add much value here vs. simple sentence splitting.
   */
  async extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>> {
    return this.offline.extractEvidence(revision);
  }

  private request(
    system: string,
    user: string,
    maxTokens: number,
    temperature: number,
  ): Parameters<ModelInvoke>[0] {
    return {
      model: this.model,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      maxTokens,
      temperature,
    };
  }

  async extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>> {
    if (evidence.length === 0) return ok([]);

    const run = newWorkflowRun(
      "llm-extract-claims",
      { evidenceCount: evidence.length },
      this.budgetUsd,
    );
    const stepped = await runModelStep(
      this.invoke,
      this.request(
        CLAIMS_SYSTEM_PROMPT,
        claimsPrompt(evidence),
        CLAIMS_MAX_TOKENS,
        CLAIMS_TEMPERATURE,
      ),
      run,
    );
    const fail = (reason: string) =>
      finishRun(this.onRunComplete, run, WorkflowRunStatus.enum.failed, reason);

    if (!stepped.ok) {
      await fail(stepped.error.message);
      return this.offline.extractClaims(evidence);
    }
    const items = extractClaimItems(stepped.value.output.content);
    if (!items || items.length === 0) {
      await fail("model returned no usable claims");
      return this.offline.extractClaims(evidence);
    }
    const claims = toClaims(items, evidence);
    if (!claims.ok) {
      await fail("evidence selection failed");
      return claims;
    }
    await finishRun(this.onRunComplete, run, WorkflowRunStatus.enum.succeeded);
    return claims;
  }

  async generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
    hints?: PatchHints,
  ): Promise<Result<KnowledgePatch>> {
    if (claims.length === 0) {
      return err(
        appError(
          ErrorCode.enum.LLM_INVALID_RESPONSE,
          "No claims to synthesize into a patch",
        ),
      );
    }
    const patchId = newPatchId();
    const plan: PatchPlan = {
      claims,
      existingPage,
      hints,
      patchId,
      targetPath: existingPage?.vaultPath ?? `pages/${patchId}.md`,
      now: new Date().toISOString(),
    };
    return this.synthesize(plan);
  }

  private async synthesize(plan: PatchPlan): Promise<Result<KnowledgePatch>> {
    const { claims, existingPage, hints, patchId } = plan;
    const pageId =
      existingPage?.id ?? `pg_${patchId.slice(PATCH_PREFIX_LENGTH)}`;
    const run = newWorkflowRun(
      "llm-generate-patch",
      { claimCount: claims.length },
      this.budgetUsd,
    );
    const stepped = await runModelStep(
      this.invoke,
      this.request(
        PAGE_SYSTEM_PROMPT,
        pagePrompt({ ...plan, pageId }),
        PAGE_MAX_TOKENS,
        PAGE_TEMPERATURE,
      ),
      run,
    );
    const fallBack = async (reason: string) => {
      await finishRun(
        this.onRunComplete,
        run,
        WorkflowRunStatus.enum.failed,
        reason,
      );
      return this.offline.generatePatch(claims, existingPage, hints);
    };

    if (!stepped.ok) return fallBack(stepped.error.message);
    const generated = stepped.value.output.content.trim();
    if (!generated.startsWith("---")) {
      return fallBack("model returned no frontmatter");
    }
    const content = stampProvenance(generated, claims, hints, existingPage);
    if (content === null) return fallBack("model page failed validation");

    // The patch carries this run id, so record the run before returning.
    await finishRun(this.onRunComplete, run, WorkflowRunStatus.enum.succeeded);
    return ok(toPatch(plan, content, run.id));
  }
}
