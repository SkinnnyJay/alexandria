/**
 * answerQuestion / verifyAnswer: assemble cited context and produce an answer.
 *
 * Uses LlmPort when provided; otherwise deterministic extractive fallback from the
 * top retrieval chunk. LLM failures fall back to extractive (never empty on hits).
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import type { AssembledContext, RetrievalQuery } from "@alexandria/contracts";
import {
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
} from "@alexandria/domain";
import type { SearchPort, LlmPort } from "../ports.js";

export interface AnswerBundle {
  question: string;
  context: AssembledContext;
  answer: string;
  citations: string[];
  /** How the answer was produced */
  mode: "extractive" | "llm";
  /**
   * Why an LLM-capable setup produced an extractive answer anyway.
   *
   * Degrading to extraction is the design; degrading silently is not — an
   * exhausted budget or a dead provider would otherwise look like an
   * unexplained, permanent drop in answer quality.
   */
  fallbackReason?: string;
}

export interface AnswerQuestionOptions {
  /** Required when using LLM mode — must come from config.llm.model */
  model?: string;
  /** Force extractive even when llm is available */
  extractiveOnly?: boolean;
}

function extractiveAnswer(context: AssembledContext): string {
  const top = context.chunks[0];
  return top
    ? top.content.slice(0, 500)
    : "No relevant knowledge found in the vault.";
}

export async function answerQuestion(
  question: string,
  ports: { search: SearchPort; llm?: LlmPort },
  queryOverrides: Partial<RetrievalQuery> = {},
  options: AnswerQuestionOptions = {},
): Promise<Result<AnswerBundle>> {
  const trimmed = question.trim();
  if (trimmed.length === 0) {
    return err(
      appError(ErrorCode.enum.INTERNAL_ERROR, "Question must not be empty"),
    );
  }

  const assembled = await ports.search.searchAndAssemble({
    query: trimmed,
    topK: queryOverrides.topK ?? DEFAULT_SEARCH_TOP_K,
    vectorWeight: queryOverrides.vectorWeight ?? DEFAULT_VECTOR_WEIGHT,
    minScore: queryOverrides.minScore ?? 0,
    ...(queryOverrides.tags !== undefined ? { tags: queryOverrides.tags } : {}),
    ...(queryOverrides.kinds !== undefined
      ? { kinds: queryOverrides.kinds }
      : {}),
  });
  if (!assembled.ok) return assembled;

  const context = assembled.value;
  const citations = context.chunks.map(
    (c, i) => `[${i + 1}] ${c.title} (${c.vaultPath})`,
  );

  const useLlm =
    ports.llm !== undefined &&
    options.extractiveOnly !== true &&
    context.chunks.length > 0;

  let fallbackReason: string | undefined;

  if (useLlm && ports.llm !== undefined) {
    if (options.model === undefined || options.model.trim().length === 0) {
      return err(
        appError(
          ErrorCode.enum.INTERNAL_ERROR,
          "LLM answer requires options.model from config (no hardcoded default)",
        ),
      );
    }
    const model = options.model;
    const llmResult = await ports.llm.complete({
      model,
      messages: [
        {
          role: "system",
          content:
            "Answer using only the provided context. Cite sources as [1], [2], etc. " +
            "If the context is insufficient, say so briefly.",
        },
        {
          role: "user",
          content: `Question: ${trimmed}\n\nContext:\n${context.contextText}\n\nCitations:\n${context.citationFooter}`,
        },
      ],
      maxTokens: 1024,
      temperature: 0.2,
    });

    if (llmResult.ok && llmResult.value.content.trim().length > 0) {
      return ok({
        question: trimmed,
        context,
        answer: llmResult.value.content.trim(),
        citations,
        mode: "llm",
      });
    }

    fallbackReason = llmResult.ok
      ? "the model returned an empty completion"
      : `${llmResult.error.code}: ${llmResult.error.message}`;
  }

  return ok({
    question: trimmed,
    context,
    answer: extractiveAnswer(context),
    citations,
    mode: "extractive",
    ...(fallbackReason !== undefined ? { fallbackReason } : {}),
  });
}

export interface VerifyAnswerResult {
  supported: boolean;
  citationCoverage: number;
  unsupportedClaims: string[];
}

const CITATION_COVERAGE_THRESHOLD = 0.5;

/**
 * Lightweight citation coverage check — does not call an LLM.
 */
export async function verifyAnswer(
  answer: string,
  context: AssembledContext,
): Promise<Result<VerifyAnswerResult>> {
  const sentences = answer
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 20);

  if (sentences.length === 0) {
    return ok({
      supported: context.chunks.length > 0,
      citationCoverage: 1,
      unsupportedClaims: [],
    });
  }

  const corpus = context.chunks.map((c) => c.content.toLowerCase()).join("\n");
  const unsupported: string[] = [];
  let supportedCount = 0;

  for (const sentence of sentences) {
    const tokens = sentence
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length > 4)
      .slice(0, 6);
    const hit = tokens.length > 0 && tokens.every((t) => corpus.includes(t));
    if (hit) supportedCount += 1;
    else unsupported.push(sentence);
  }

  const citationCoverage = supportedCount / sentences.length;
  return ok({
    supported: citationCoverage >= CITATION_COVERAGE_THRESHOLD,
    citationCoverage,
    unsupportedClaims: unsupported,
  });
}
