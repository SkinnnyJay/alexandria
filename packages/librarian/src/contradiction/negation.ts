import type { KnowledgePage } from "@alexandria/contracts";
import type { PageSentence } from "./pairs.js";
import { buildPostings, jaccard, orderedPair } from "./pairs.js";
import { extractClaimSentences, tokenize } from "./text.js";
import type { ConflictPair } from "./types.js";

const JACCARD_THRESHOLD = 0.45;
const MIN_SHARED_CONTENT_TOKENS = 3;

interface Candidate extends PageSentence {
  tokens: Set<string>;
}

function splitByPolarity(pages: KnowledgePage[]) {
  const asserted: Candidate[] = [];
  const negated: Candidate[] = [];
  pages.forEach((page, index) => {
    for (const sentence of extractClaimSentences(page)) {
      const candidate = {
        sentence,
        tokens: tokenize(sentence.text),
        page: index,
      };
      if (sentence.hasNegation) negated.push(candidate);
      else asserted.push(candidate);
    }
  });
  return { asserted, negated };
}

function sharedCounts(
  tokens: Set<string>,
  postings: Map<string, number[]>,
): Map<number, number> {
  const overlap = new Map<number, number>();
  for (const token of tokens) {
    for (const i of postings.get(token) ?? []) {
      overlap.set(i, (overlap.get(i) ?? 0) + 1);
    }
  }
  return overlap;
}

function toConflict(
  a: Candidate,
  b: Candidate | undefined,
  shared: number,
): ConflictPair | undefined {
  if (shared < MIN_SHARED_CONTENT_TOKENS) return undefined;
  if (b === undefined || b.page === a.page) return undefined;
  const score = jaccard(a.tokens.size, b.tokens.size, shared);
  if (score < JACCARD_THRESHOLD) return undefined;
  return { ...orderedPair(a, b), jaccard: score, kind: "negation" };
}

export function detectNegationConflicts(
  pages: KnowledgePage[],
): ConflictPair[] {
  const { asserted, negated } = splitByPolarity(pages);
  const postings = buildPostings(negated.map((c) => c.tokens));
  return asserted.flatMap((a) =>
    [...sharedCounts(a.tokens, postings)].flatMap(([i, shared]) => {
      const conflict = toConflict(a, negated[i], shared);
      return conflict === undefined ? [] : [conflict];
    }),
  );
}
