import type { ClaimSentence, ConflictPair } from "./types.js";

export interface PageSentence {
  sentence: ClaimSentence;
  page: number;
}

export function pairKey(a: ClaimSentence, b: ClaimSentence): string {
  const left = `${a.vaultPath}|${a.text}`;
  const right = `${b.vaultPath}|${b.text}`;
  return left < right ? `${left}||${right}` : `${right}||${left}`;
}

/** Inverted index from token to the positions that contain it. */
export function buildPostings(
  tokenSets: Array<Set<string>>,
): Map<string, number[]> {
  const postings = new Map<string, number[]>();
  tokenSets.forEach((tokens, i) => {
    for (const token of tokens) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [i]);
      else list.push(i);
    }
  });
  return postings;
}

export function jaccard(left: number, right: number, shared: number): number {
  const union = left + right - shared;
  return union === 0 ? 0 : shared / union;
}

/** Earlier page first, so the rendered review page is stable. */
export function orderedPair(
  a: PageSentence,
  b: PageSentence,
): Pick<ConflictPair, "a" | "b"> {
  const [first, second] = a.page < b.page ? [a, b] : [b, a];
  return { a: first.sentence, b: second.sentence };
}
