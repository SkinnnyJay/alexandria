import type { RetrievalQuery } from "@alexandria/contracts";
import {
  DEFAULT_SEARCH_TOP_K,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
} from "@alexandria/domain";
import { allOf } from "../sql.js";

const MAX_FTS_TERMS = 32;
const MAX_FTS_TERM_CHARS = 64;

const FTS_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "did",
  "do",
  "does",
  "for",
  "from",
  "how",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "use",
  "uses",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "with",
]);

export function sanitizeFtsQuery(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Split on punctuation, never strip it: FTS5 indexes "AC/DC" as "ac" and "dc".
  // Unicode classes, because \w is ASCII-only.
  const words = trimmed
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .filter((w) => w.length > 1 && !FTS_STOP_WORDS.has(w))
    .slice(0, MAX_FTS_TERMS);
  if (words.length === 0) return null;
  // Quoting prevents FTS5 operator injection.
  return allOf(
    words.map((w) => `"${w.replace(/"/g, '""').slice(0, MAX_FTS_TERM_CHARS)}"`),
  );
}

export function boundQuery(query: RetrievalQuery): RetrievalQuery {
  const rawTopK = query.topK ?? DEFAULT_SEARCH_TOP_K;
  const topK = Math.min(Math.max(1, rawTopK), MAX_SEARCH_TOP_K);
  const q =
    query.query.length > MAX_SEARCH_QUERY_CHARS
      ? query.query.slice(0, MAX_SEARCH_QUERY_CHARS)
      : query.query;
  return {
    ...query,
    query: q,
    topK,
  };
}
