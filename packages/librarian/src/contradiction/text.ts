import type { KnowledgePage } from "@alexandria/contracts";
import type { ClaimSentence } from "./types.js";

const MAX_SENTENCES_PER_PAGE = 30;
const MIN_SENTENCE_LEN = 40;
const MAX_SENTENCE_LEN = 280;
const MIN_TOKEN_LEN = 3;

// `unlike` and `opposite` are deliberately absent: they caused many false positives.
const NEGATION_RE =
  /\b(not|never|neither|nor|without|cannot|can't|won't|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|contrary|false|incorrect|untrue)\b/i;

const VERBISH_RE =
  /\b(is|are|was|were|be|been|being|has|have|had|do|does|did|can|could|will|would|shall|should|may|might|must|need|needs|[a-z]+ed|[a-z]+ing)\b/i;

const QUESTION_RE =
  /^\s*(who|what|when|where|why|how|is|are|do|does|did|can|could|would|should)\b/i;

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "for",
  "and",
  "or",
  "that",
  "this",
  "with",
  "as",
  "by",
  "from",
  "it",
  "its",
  "be",
  "is",
  "are",
  "was",
  "were",
  "not",
  "never",
  "neither",
  "nor",
  "without",
]);

// Unicode-aware: an ASCII split destroys accented words and fabricates matches.
const NON_WORD_RE = /[^\p{L}\p{N}]+/u;

export function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(NON_WORD_RE)
      .filter((t) => t.length >= MIN_TOKEN_LEN && !STOPWORDS.has(t)),
  );
}

/** Like {@link tokenize}, without bare numbers. */
export function tokenizeWords(text: string): Set<string> {
  return new Set([...tokenize(text)].filter((t) => !/^\d+$/.test(t)));
}

function isQuestion(sentence: string): boolean {
  const trimmed = sentence.trim();
  return trimmed.endsWith("?") || QUESTION_RE.test(trimmed);
}

function looksFactual(sentence: string): boolean {
  return VERBISH_RE.test(sentence) && !isQuestion(sentence);
}

/** Extract claim-like sentences from a page body (capped). */
export function extractClaimSentences(page: KnowledgePage): ClaimSentence[] {
  const chunks = page.body.split(/(?<=[.!?])\s+/);
  const out: ClaimSentence[] = [];

  for (const raw of chunks) {
    if (out.length >= MAX_SENTENCES_PER_PAGE) break;
    const text = raw.trim().replace(/\s+/g, " ");
    if (text.length < MIN_SENTENCE_LEN || text.length > MAX_SENTENCE_LEN) {
      continue;
    }
    if (!looksFactual(text)) continue;

    out.push({
      text,
      pageTitle: page.title,
      vaultPath: page.vaultPath,
      hasNegation: NEGATION_RE.test(text),
    });
  }

  return out;
}
