import type { KnowledgePage } from "@alexandria/contracts";
import type { PageSentence } from "./pairs.js";
import { buildPostings, jaccard, orderedPair } from "./pairs.js";
import {
  measurementDisagreement,
  measurementsOf,
  sharesSubject,
} from "./quantities.js";
import { extractClaimSentences, tokenizeWords } from "./text.js";
import type { ConflictPair } from "./types.js";

const MEASUREMENT_JACCARD_THRESHOLD = 0.6;
const MEASUREMENT_MIN_SHARED_TOKENS = 4;
const MEASUREMENT_MIN_DISTINCTIVE_TOKENS = 2;
const DISTINCTIVE_MAX_DOCUMENT_FRACTION = 0.01;
const MIN_DISTINCTIVE_CEILING = 2;

interface Quantified extends PageSentence {
  words: Set<string>;
  quantities: Map<string, Set<number>>;
}

interface Corpus {
  quantified: Quantified[];
  postings: Map<string, number[]>;
  isDistinctive: (token: string) => boolean;
}

interface Overlap {
  shared: number;
  distinctive: number;
}

function quantifiedSentences(pages: KnowledgePage[]): Quantified[] {
  return pages.flatMap((page, index) =>
    extractClaimSentences(page).flatMap((sentence) => {
      const quantities = measurementsOf(sentence.text);
      if (quantities.size === 0) return [];
      const words = tokenizeWords(sentence.text);
      return [{ sentence, words, quantities, page: index }];
    }),
  );
}

function buildCorpus(pages: KnowledgePage[]): Corpus {
  const quantified = quantifiedSentences(pages);
  const postings = buildPostings(quantified.map((q) => q.words));
  const ceiling = Math.max(
    MIN_DISTINCTIVE_CEILING,
    Math.floor(quantified.length * DISTINCTIVE_MAX_DOCUMENT_FRACTION),
  );
  const isDistinctive = (token: string) =>
    (postings.get(token)?.length ?? 0) <= ceiling;
  return { quantified, postings, isDistinctive };
}

/** Word overlap between sentence `i` and each later sentence. */
function laterOverlaps(i: number, corpus: Corpus): Map<number, Overlap> {
  const overlaps = new Map<number, Overlap>();
  for (const token of corpus.quantified[i]?.words ?? []) {
    const rare = corpus.isDistinctive(token) ? 1 : 0;
    for (const j of corpus.postings.get(token) ?? []) {
      if (j <= i) continue;
      const seen = overlaps.get(j) ?? { shared: 0, distinctive: 0 };
      overlaps.set(j, {
        shared: seen.shared + 1,
        distinctive: seen.distinctive + rare,
      });
    }
  }
  return overlaps;
}

function toConflict(
  a: Quantified,
  b: Quantified | undefined,
  overlap: Overlap,
  isDistinctive: Corpus["isDistinctive"],
): ConflictPair | undefined {
  if (overlap.shared < MEASUREMENT_MIN_SHARED_TOKENS) return undefined;
  if (overlap.distinctive < MEASUREMENT_MIN_DISTINCTIVE_TOKENS) {
    return undefined;
  }
  if (b === undefined || b.page === a.page) return undefined;
  const score = jaccard(a.words.size, b.words.size, overlap.shared);
  if (score < MEASUREMENT_JACCARD_THRESHOLD) return undefined;
  if (!sharesSubject(a.sentence, b.sentence, isDistinctive)) return undefined;
  const disagreement = measurementDisagreement(a.quantities, b.quantities);
  if (disagreement === null) return undefined;
  return {
    ...orderedPair(a, b),
    jaccard: score,
    kind: "measurement",
    disagreement,
  };
}

export function detectMeasurementConflicts(
  pages: KnowledgePage[],
): ConflictPair[] {
  const corpus = buildCorpus(pages);
  const { quantified, isDistinctive } = corpus;
  return quantified.flatMap((a, i) =>
    [...laterOverlaps(i, corpus)].flatMap(([j, overlap]) => {
      const conflict = toConflict(a, quantified[j], overlap, isDistinctive);
      return conflict === undefined ? [] : [conflict];
    }),
  );
}
