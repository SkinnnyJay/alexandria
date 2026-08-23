/**
 * Retrieval: query + result contracts for the hybrid search layer.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import {
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
  MAX_SEARCH_FILTER_VALUES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TAG_CHARS,
  MAX_SEARCH_TOP_K,
  PageId,
  PageKind,
  SourceId,
} from "@alexandria/domain";

export const RetrievalQuery = z.object({
  /** Natural language query string */
  query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  /** Max number of results to return */
  topK: z
    .number()
    .int()
    .positive()
    .max(MAX_SEARCH_TOP_K)
    .default(DEFAULT_SEARCH_TOP_K),
  /** Optional filter by page kind */
  kinds: z.array(PageKind).max(MAX_SEARCH_FILTER_VALUES).optional(),
  /** Optional tag filter (AND semantics) */
  tags: z
    .array(z.string().min(1).max(MAX_SEARCH_TAG_CHARS))
    .max(MAX_SEARCH_FILTER_VALUES)
    .optional(),
  /** 0-1 blend of lexical vs. vector score: 0 = pure lexical, 1 = pure vector */
  vectorWeight: z.number().min(0).max(1).default(DEFAULT_VECTOR_WEIGHT),
  /** Minimum RRF score threshold (0 disables) */
  minScore: z.number().nonnegative().default(0),
});
export type RetrievalQuery = z.infer<typeof RetrievalQuery>;

export const RetrievalHit = z.object({
  pageId: PageId,
  vaultPath: z.string().min(1),
  title: z.string(),
  /** Relevant excerpt from the page body */
  excerpt: z.string(),
  /** Combined RRF score */
  score: z.number().nonnegative(),
  /** Lexical (FTS5) rank component */
  lexicalRank: z.number().nonnegative().optional(),
  /** Vector rank component */
  vectorRank: z.number().nonnegative().optional(),
  tags: z.array(z.string()).default([]),
  sourceIds: z.array(SourceId).default([]),
});
export type RetrievalHit = z.infer<typeof RetrievalHit>;

export const RetrievalResult = z.object({
  query: z.string(),
  hits: z.array(RetrievalHit),
  totalFound: z.number().int().nonnegative(),
  durationMs: z.number().int().nonnegative(),
  usedVector: z.boolean(),
});
export type RetrievalResult = z.infer<typeof RetrievalResult>;

// ── Context assembly ──────────────────────────────────────────────────────────

export const ContextChunk = z.object({
  pageId: PageId,
  vaultPath: z.string(),
  title: z.string(),
  content: z.string(),
  score: z.number().nonnegative(),
  /** Citation marker: [1], [2], etc. */
  citationIndex: z.number().int().positive(),
});
export type ContextChunk = z.infer<typeof ContextChunk>;

export const AssembledContext = z.object({
  /** Formatted context string for LLM injection */
  contextText: z.string(),
  chunks: z.array(ContextChunk),
  /** Token estimate for contextText */
  estimatedTokens: z.number().int().nonnegative(),
  /** Citation list formatted for appending to LLM response */
  citationFooter: z.string(),
});
export type AssembledContext = z.infer<typeof AssembledContext>;
