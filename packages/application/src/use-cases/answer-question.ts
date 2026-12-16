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
import { DEFAULT_LLM_TEMPERATURE } from "@alexandria/contracts";
import {
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
} from "@alexandria/domain";
import type { SearchPort, LlmPort } from "../ports.js";

const EXTRACTIVE_ANSWER_CHARS = 500;
const ANSWER_MAX_TOKENS = 1_024;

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
    ? top.content.slice(0, EXTRACTIVE_ANSWER_CHARS)
    : "No relevant knowledge found in the vault.";
}

function buildQuery(
  query: string,
  overrides: Partial<RetrievalQuery>,
): RetrievalQuery {
  return {
    query,
    topK: overrides.topK ?? DEFAULT_SEARCH_TOP_K,
    vectorWeight: overrides.vectorWeight ?? DEFAULT_VECTOR_WEIGHT,
    minScore: overrides.minScore ?? 0,
    ...(overrides.tags !== undefined ? { tags: overrides.tags } : {}),
    ...(overrides.kinds !== undefined ? { kinds: overrides.kinds } : {}),
  };
}

type LlmAttempt = { answer: string } | { fallbackReason: string };

async function askModel(
  llm: LlmPort,
  model: string,
  question: string,
  context: AssembledContext,
): Promise<LlmAttempt> {
  const result = await llm.complete({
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
        content: `Question: ${question}\n\nContext:\n${context.contextText}\n\nCitations:\n${context.citationFooter}`,
      },
    ],
    maxTokens: ANSWER_MAX_TOKENS,
    temperature: DEFAULT_LLM_TEMPERATURE,
  });
  if (!result.ok) {
    return {
      fallbackReason: `${result.error.code}: ${result.error.message}`,
    };
  }
  const answer = result.value.content.trim();
  return answer.length > 0
    ? { answer }
    : { fallbackReason: "the model returned an empty completion" };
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

  const assembled = await ports.search.searchAndAssemble(
    buildQuery(trimmed, queryOverrides),
  );
  if (!assembled.ok) return assembled;

  const context = assembled.value;
  const citations = context.chunks.map(
    (c, i) => `[${i + 1}] ${c.title} (${c.vaultPath})`,
  );
  const bundle = { question: trimmed, context, citations };
  const extractive = {
    ...bundle,
    answer: extractiveAnswer(context),
    mode: "extractive" as const,
  };

  const { llm } = ports;
  if (
    llm === undefined ||
    options.extractiveOnly === true ||
    context.chunks.length === 0
  ) {
    return ok(extractive);
  }
  const { model } = options;
  if (model === undefined || model.trim().length === 0) {
    return err(
      appError(
        ErrorCode.enum.INTERNAL_ERROR,
        "LLM answer requires options.model from config (no hardcoded default)",
      ),
    );
  }

  const attempt = await askModel(llm, model, trimmed, context);
  if ("answer" in attempt) {
    return ok({ ...bundle, answer: attempt.answer, mode: "llm" });
  }
  return ok({ ...extractive, fallbackReason: attempt.fallbackReason });
}

export interface VerifyAnswerResult {
  supported: boolean;
  citationCoverage: number;
  unsupportedClaims: string[];
}

const CITATION_COVERAGE_THRESHOLD = 0.5;
/** Shorter fragments are not treated as claims. */
const MIN_SENTENCE_CHARS = 20;
const MIN_TOKEN_CHARS = 4;
const TOKENS_PER_SENTENCE = 6;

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
    .filter((s) => s.length > MIN_SENTENCE_CHARS);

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
      .filter((t) => t.length > MIN_TOKEN_CHARS)
      .slice(0, TOKENS_PER_SENTENCE);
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
