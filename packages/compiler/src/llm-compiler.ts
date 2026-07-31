/**
 * LLM-backed compiler: uses a language model to extract evidence, claims, and generate patches.
 *
 * Falls back to OfflineCompiler behavior for evidence extraction (chunking is deterministic).
 * LLM is used for claim extraction and patch generation, which are judgment-intensive.
 *
 * @packageDocumentation
 */
import { newClaimId, newPatchId, newWorkflowRunId } from "@alexandria/domain";
import type {
  SourceRevision,
  Evidence,
  Claim,
  KnowledgePatch,
  KnowledgePage,
  WorkflowRun,
} from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { err, ok, appError } from "@alexandria/errors";
import { runStep } from "@alexandria/workflow";
import type { WorkflowContext } from "@alexandria/workflow";
import { z } from "zod";
import type { CompilerPort } from "./types.js";
import { OfflineCompiler } from "./offline-compiler.js";

const workflowLogger = {
  error(_obj: unknown, _msg?: string): void {},
  warn(_obj: unknown, _msg?: string): void {},
};

function newClaimWorkflowRun(evidenceCount: number, budgetUsd: number): WorkflowRun {
  return {
    id: newWorkflowRunId(),
    schemaVersion: 1,
    workflowName: "llm-extract-claims",
    status: "running",
    steps: [],
    triggerInput: { evidenceCount },
    totalTokensUsed: 0,
    totalCostUsd: 0,
    budgetUsd,
    startedAt: new Date().toISOString(),
  };
}

type ModelInvoke = (req: {
  model: string;
  messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
  maxTokens: number;
  temperature: number;
}) => Promise<
  Result<{
    content: string;
    usage?: { inputTokens: number; outputTokens: number; estimatedCostUsd: number };
  }>
>;

const ClaimItemSchema = z.object({
  statement: z.string().min(1),
  confidence: z.number().min(0).max(1).default(0.5),
  status: z.enum(["supported", "disputed", "unsupported", "retracted"]).default("supported"),
});

function extractClaimItems(text: string): z.infer<typeof ClaimItemSchema>[] | null {
  const fenceMatch = /```json\s*([\s\S]*?)```/.exec(text);
  const candidate = fenceMatch ? fenceMatch[1]!.trim() : text;

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    const arr = z.array(z.unknown()).safeParse(parsed);
    if (!arr.success) return null;

    const items: z.infer<typeof ClaimItemSchema>[] = [];
    for (const raw of arr.data) {
      const item = ClaimItemSchema.safeParse(raw);
      if (item.success) items.push(item.data);
    }
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}

export class LlmCompiler implements CompilerPort {
  private readonly offline = new OfflineCompiler();

  constructor(
    private readonly invoke: ModelInvoke,
    private readonly model: string,
    private readonly budgetUsd: number = 0,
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

  async extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>> {
    if (evidence.length === 0) return ok([]);

    const now = new Date().toISOString();
    const excerpts = evidence
      .slice(0, 20) // cap to avoid huge prompts
      .map((e, i) => `[${i + 1}] ${e.excerpt}`)
      .join("\n\n");

    const systemPrompt = `You are a knowledge extraction specialist. Extract concise, factual claims from evidence passages.
Return ONLY a JSON array. Each element must be an object with:
- "statement": string — a single, standalone factual claim
- "confidence": number 0.0-1.0 — how certain the claim is
- "status": "supported" | "disputed" | "unsupported"

No preamble, no explanation. Just the JSON array.`;

    const userPrompt = `Extract factual claims from these evidence passages:\n\n${excerpts}`;

    const run = newClaimWorkflowRun(evidence.length, this.budgetUsd);
    const ctx: WorkflowContext = {
      budgetUsd: this.budgetUsd,
      spentUsd: 0,
      logger: workflowLogger,
    };

    const stepped = await runStep(
      {
        name: "llm-extract-claims",
        maxAttempts: 3,
        retryDelayMs: 200,
        run: (_stepCtx, _input) =>
          this.invoke({
            model: this.model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            maxTokens: 2048,
            temperature: 0.1,
          }),
      },
      ctx,
      null,
      run,
    );

    if (!stepped.ok) {
      // Degrade gracefully to offline claim extraction after retries exhausted
      return this.offline.extractClaims(evidence);
    }

    const items = extractClaimItems(stepped.value.output.content);

    if (!items || items.length === 0) {
      return this.offline.extractClaims(evidence);
    }

    const claims: Claim[] = items.map((item, i) => {
      const evd = evidence[i % evidence.length]!;
      return {
        id: newClaimId(),
        schemaVersion: 1 as const,
        statement: item.statement.trim(),
        status: item.status,
        evidenceIds: [evd.id],
        confidence: item.confidence,
        tags: [],
        extractedAt: now,
        updatedAt: now,
      };
    });

    return ok(claims);
  }

  async generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
  ): Promise<Result<KnowledgePatch>> {
    if (claims.length === 0) {
      return err(appError("LLM_INVALID_RESPONSE", "No claims to synthesize into a patch"));
    }

    const now = new Date().toISOString();
    const patchId = newPatchId();
    const targetPath = existingPage?.vaultPath ?? `pages/${patchId}.md`;

    const claimList = claims.map((c) => `- ${c.statement}`).join("\n");
    const existingContext = existingPage
      ? `\n\nThe page already exists with this content — update and improve it:\n\`\`\`\n${existingPage.body.slice(0, 3000)}\n\`\`\``
      : "";

    const systemPrompt = `You are a knowledge base author. Write concise, accurate knowledge pages in Markdown.
The page MUST begin with valid YAML frontmatter containing: id, kind, status, title, tags, sourceIds, claimIds, createdAt, updatedAt, vaultPath, schemaVersion.

Use this exact frontmatter structure:
---
id: <page_id>
kind: concept
status: draft
title: <descriptive title>
tags: [<relevant, tags>]
sourceIds: []
claimIds: []
createdAt: <iso_datetime>
updatedAt: <iso_datetime>
vaultPath: <path/to/page.md>
schemaVersion: 1
---

After the frontmatter, write well-organized Markdown content synthesizing the claims. Be concise and accurate.`;

    const pageId = existingPage?.id ?? `pg_${patchId.slice(3)}`;
    const userPrompt = `Create a knowledge page synthesizing these claims:

${claimList}${existingContext}

Use:
- id: ${pageId}
- createdAt: ${now}
- updatedAt: ${now}
- vaultPath: ${targetPath}`;

    const run = newClaimWorkflowRun(claims.length, this.budgetUsd);
    const ctx: WorkflowContext = {
      budgetUsd: this.budgetUsd,
      spentUsd: 0,
      logger: workflowLogger,
    };

    const stepped = await runStep(
      {
        name: "llm-generate-patch",
        maxAttempts: 3,
        retryDelayMs: 200,
        run: (_stepCtx, _input) =>
          this.invoke({
            model: this.model,
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
            maxTokens: 4096,
            temperature: 0.2,
          }),
      },
      ctx,
      null,
      run,
    );

    if (!stepped.ok) {
      return this.offline.generatePatch(claims, existingPage);
    }

    const proposedContent = stepped.value.output.content.trim();

    if (!proposedContent.startsWith("---")) {
      // LLM didn't produce frontmatter — fall back to offline patch generation
      return this.offline.generatePatch(claims, existingPage);
    }

    const patch: KnowledgePatch = {
      id: patchId,
      schemaVersion: 1 as const,
      op: existingPage ? "update" : "create",
      state: "staged",
      phase: "compile",
      targetPath,
      proposedContent,
      diff: "",
      rationale: `LLM synthesized ${claims.length} claim(s) into a knowledge page`,
      sourceIds: [],
      claimIds: claims.map((c) => c.id),
      createdAt: now,
      updatedAt: now,
      ...(existingPage ? { targetPageId: existingPage.id } : {}),
    };

    return ok(patch);
  }
}
