export const CONTRADICTION_REVIEW_PATH = "reviews/contradictions.md";

export interface ClaimSentence {
  text: string;
  pageTitle: string;
  vaultPath: string;
  hasNegation: boolean;
}

export interface ConflictPair {
  a: ClaimSentence;
  b: ClaimSentence;
  jaccard: number;
  /** How the two disagree. */
  kind: "negation" | "measurement";
  /** For a measurement conflict, what disagrees: `km/h: 200 vs 225`. */
  disagreement?: string;
}
