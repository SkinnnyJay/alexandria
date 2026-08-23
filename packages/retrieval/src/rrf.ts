/**
 * Reciprocal Rank Fusion (RRF) utilities for combining lexical and vector search results.
 *
 * @packageDocumentation
 */

export interface RankedItem {
  id: string;
  rank: number;
}

/**
 * RRF score for a single rank position.
 * @param rank - 1-based rank position
 * @param k - smoothing constant (default 60)
 */
export function rrfScore(rank: number, k: number = 60): number {
  return 1 / (k + rank);
}

/**
 * Combine lexical and vector ranked lists using RRF.
 *
 * Items missing from one list are assigned rank = list.length + 1 for that list.
 * Combined score = (1 - vectorWeight) * lexicalRrfScore + vectorWeight * vectorRrfScore
 *
 * @returns Map from item id to combined score
 */
export function fuseRankedLists(
  lexical: RankedItem[],
  vector: RankedItem[],
  vectorWeight: number,
): Map<string, number> {
  const lexicalWeight = 1 - vectorWeight;
  const lexicalFallbackRank = lexical.length + 1;
  const vectorFallbackRank = vector.length + 1;

  const lexicalMap = new Map<string, number>(
    lexical.map((x) => [x.id, x.rank]),
  );
  const vectorMap = new Map<string, number>(vector.map((x) => [x.id, x.rank]));

  const allIds = new Set<string>([
    ...lexical.map((x) => x.id),
    ...vector.map((x) => x.id),
  ]);

  const scores = new Map<string, number>();
  for (const id of allIds) {
    const lRank = lexicalMap.get(id) ?? lexicalFallbackRank;
    const vRank = vectorMap.get(id) ?? vectorFallbackRank;
    const score =
      lexicalWeight * rrfScore(lRank) + vectorWeight * rrfScore(vRank);
    scores.set(id, score);
  }

  return scores;
}
