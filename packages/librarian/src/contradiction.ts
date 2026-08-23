/**
 * Vault-level contradiction detection: find opposing claim-like sentences
 * across pages and stage a synthesis review page.
 *
 * @packageDocumentation
 */
import { createHash } from "node:crypto";
import type { KnowledgePage, KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { newPageId, newPatchId } from "@alexandria/domain";
import { serializePage } from "@alexandria/vault";

export const CONTRADICTION_REVIEW_PATH = "reviews/contradictions.md";
const MAX_SENTENCES_PER_PAGE = 30;
const MAX_CONFLICTS_IN_REVIEW = 50;
const MIN_SENTENCE_LEN = 40;
const MAX_SENTENCE_LEN = 280;
const JACCARD_THRESHOLD = 0.45;
const MIN_SHARED_CONTENT_TOKENS = 3;

/**
 * Thresholds for measurement conflicts, deliberately stricter than for
 * negation. A negation is explicit evidence that two sentences disagree;
 * differing numbers are only evidence once the sentences are near-identical
 * otherwise, so the similarity bar has to be higher to stay useful.
 */
const MEASUREMENT_JACCARD_THRESHOLD = 0.6;
const MEASUREMENT_MIN_SHARED_TOKENS = 4;

/**
 * Shared tokens that must be distinctive, and how common a token may be to
 * count as one.
 *
 * Structural similarity is not subject identity. "The remaining sets were
 * finally withdrawn in 2011" and "The remaining sets were finally withdrawn in
 * 1998" overlap heavily and disagree on a year, but they are about two
 * different train classes — every shared word is boilerplate. Requiring some
 * of the overlap to be rare forces the pair to share something that actually
 * names a subject.
 */
const MEASUREMENT_MIN_DISTINCTIVE_TOKENS = 2;
const DISTINCTIVE_MAX_DOCUMENT_FRACTION = 0.01;

/**
 * A quantity with a unit. Matching on the *unit* is what keeps this precise:
 * a railway corpus is full of bare numbers that are identifiers rather than
 * quantities — locomotive 1199, class 66 — and comparing those would report a
 * conflict every time two pages discussed different engines.
 */
const MEASUREMENT_RE =
  /(\d[\d,]*(?:\.\d+)?)\s*(km\/h|mph|kW|MW|hp|mm|cm|km|kg|tonnes?|tons?|volts?|kV|ft|mi|lb|psi|Hz)\b/gi;

/** A bare four-digit year, treated as a quantity in the unit "year". */
const YEAR_RE = /\b(1[5-9]\d{2}|20\d{2})\b/g;

/**
 * Strong negation cues. Bare "no" is omitted as too noisy, and two former
 * entries were removed after they dominated the false positives on a corpus
 * of 4,316 encyclopedia articles:
 *
 * - `unlike` is comparative, not negating. "Unlike the smaller class, the
 *   manifold was welded into the saddle" *asserts* that it was welded; read
 *   as a negation it contradicts the page that says the same thing. It
 *   appeared in 10% of the corpus.
 * - `opposite` is almost always a noun there — "the opposite end of the
 *   platform", "rotating in the opposite direction" — 231 occurrences, none
 *   of them negating the sentence they sit in.
 *
 * `contrary` stays: it appears 17 times and nearly always as "contrary to",
 * which does signal disagreement.
 */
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

/**
 * Token separator for both tokenizers below.
 *
 * Unicode-aware, and it has to be. Splitting on `[^a-z0-9]+` deleted every
 * accented word in the corpus: "Ålgård" produced no fragment long enough to
 * keep, so two sentences about different Norwegian lines became
 * token-identical and were reported as contradicting each other. "Zürich"
 * fared worse than vanishing — it left "rich", colliding with the ordinary
 * English word. A third of the railway corpus contains accented words.
 */
const NON_WORD_RE = /[^\p{L}\p{N}]+/u;

/** Content tokens with pure numbers removed, for comparing sentences that differ only in a quantity. */
function tokenizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(NON_WORD_RE)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t)),
  );
}

/**
 * Quantities in `text`, keyed by unit.
 *
 * Units are lower-cased and de-pluralised so "tonne" and "tonnes" group, but
 * genuinely different units are never merged: comparing 200 km/h against
 * 124 mph would report a conflict between two ways of writing the same speed,
 * so unmatched units are simply not compared.
 */
function measurementsOf(text: string): Map<string, Set<number>> {
  const found = new Map<string, Set<number>>();
  const add = (unit: string, raw: string) => {
    const value = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(value)) return;
    const key = unit.toLowerCase().replace(/s$/, "");
    const set = found.get(key);
    if (set === undefined) found.set(key, new Set([value]));
    else set.add(value);
  };

  for (const m of text.matchAll(MEASUREMENT_RE)) {
    if (m[1] !== undefined && m[2] !== undefined) add(m[2], m[1]);
  }
  for (const m of text.matchAll(YEAR_RE)) {
    if (m[1] !== undefined) add("year", m[1]);
  }
  return found;
}

/**
 * Whether two sentences are plausibly about the same thing.
 *
 * Approximated by their pages sharing a distinctive title token. It is a
 * heuristic and it is conservative: sources that name the same subject
 * differently will be missed. Getting this right in general is entity
 * resolution, which is what the LLM compiler is for — this pass only has to
 * avoid the obvious wrong answers.
 */
function sharesSubject(
  a: ClaimSentence,
  b: ClaimSentence,
  isDistinctive: (token: string) => boolean,
): boolean {
  const left = tokenizeWords(a.pageTitle);
  if (left.size === 0) return false;
  const right = tokenizeWords(b.pageTitle);
  for (const token of left) {
    if (right.has(token) && isDistinctive(token)) return true;
  }
  return false;
}

/** The first unit both sides quantify differently, or null when they agree. */
function measurementDisagreement(
  a: Map<string, Set<number>>,
  b: Map<string, Set<number>>,
): string | null {
  for (const [unit, left] of a) {
    const right = b.get(unit);
    if (right === undefined) continue;
    const same =
      left.size === right.size && [...left].every((v) => right.has(v));
    if (same) continue;
    const fmt = (s: Set<number>) => [...s].sort((x, y) => x - y).join(", ");
    return `${unit}: ${fmt(left)} vs ${fmt(right)}`;
  }
  return null;
}

function tokenize(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(NON_WORD_RE)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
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

function pairKey(a: ClaimSentence, b: ClaimSentence): string {
  const left = `${a.vaultPath}|${a.text}`;
  const right = `${b.vaultPath}|${b.text}`;
  return left < right ? `${left}||${right}` : `${right}||${left}`;
}

/**
 * Detect cross-page conflicting sentence pairs.
 * Returns a stably sorted, capped list for deterministic review pages.
 */
export function detectConflictPairs(pages: KnowledgePage[]): ConflictPair[] {
  const eligible = pages.filter(
    (p) => p.status !== "archived" && p.vaultPath !== CONTRADICTION_REVIEW_PATH,
  );

  /** A sentence with its token set and the page it came from. */
  interface Candidate {
    sentence: ClaimSentence;
    tokens: Set<string>;
    page: number;
  }

  // Split by polarity up front. A conflict *requires* opposing polarity, so an
  // asserted sentence can only ever match a negated one — comparing asserted
  // against asserted is work that can never produce a result. Negations are a
  // small minority of ordinary prose, which is what makes this worth doing.
  const asserted: Candidate[] = [];
  const negated: Candidate[] = [];
  eligible.forEach((page, index) => {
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

  // Inverted index over the negated side: token -> the sentences containing it.
  // A pair needs MIN_SHARED_CONTENT_TOKENS in common, so only sentences that
  // share tokens are worth scoring, and the index finds exactly those. Without
  // it every sentence is compared against every other, which is quadratic in
  // page count and reaches minutes per run on a few thousand pages.
  const postings = new Map<string, number[]>();
  negated.forEach((candidate, i) => {
    for (const token of candidate.tokens) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [i]);
      else list.push(i);
    }
  });

  const conflicts: ConflictPair[] = [];
  // Reused across iterations: candidate index -> tokens shared with `a`.
  const overlap = new Map<number, number>();

  for (const a of asserted) {
    if (a.tokens.size === 0) continue;

    overlap.clear();
    for (const token of a.tokens) {
      const list = postings.get(token);
      if (list === undefined) continue;
      for (const i of list) overlap.set(i, (overlap.get(i) ?? 0) + 1);
    }

    for (const [i, shared] of overlap) {
      if (shared < MIN_SHARED_CONTENT_TOKENS) continue;
      const b = negated[i];
      if (b === undefined || b.page === a.page) continue;

      // Both sides are sets, so the overlap count *is* the intersection size —
      // no need to walk the sets again to score them.
      const union = a.tokens.size + b.tokens.size - shared;
      if (union === 0) continue;
      const score = shared / union;
      if (score < JACCARD_THRESHOLD) continue;

      // Earlier page first, matching the order the previous pairwise scan
      // produced, so the rendered review page is unchanged.
      const first = a.page < b.page ? a : b;
      const second = a.page < b.page ? b : a;
      conflicts.push({
        a: first.sentence,
        b: second.sentence,
        jaccard: score,
        kind: "negation",
      });
    }
  }

  conflicts.push(...detectMeasurementConflicts(eligible));

  // Negation conflicts rank first, then by a stable key.
  //
  // An explicit "not" is direct evidence of disagreement; differing numbers
  // are circumstantial, and on real prose they are the noisier of the two. A
  // single sorted list let the noisy kind fill the capped review page and push
  // the reliable findings off the end — 45 measurement hits crowding out 5
  // negation ones on a 4,316-page corpus.
  const rank = (c: ConflictPair) => (c.kind === "negation" ? 0 : 1);
  conflicts.sort((x, y) => {
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    const kx = pairKey(x.a, x.b);
    const ky = pairKey(y.a, y.b);
    return kx < ky ? -1 : kx > ky ? 1 : 0;
  });

  return conflicts.slice(0, MAX_CONFLICTS_IN_REVIEW);
}

/**
 * Sentences that say nearly the same thing but quantify it differently.
 *
 * The negation pass above only fires on an explicit "not", which misses the
 * disagreement reference material actually contains: one page giving a top
 * speed of 200 km/h where another says 225. Only sentences carrying a
 * quantity take part, and only quantities sharing a unit are compared.
 */
function detectMeasurementConflicts(pages: KnowledgePage[]): ConflictPair[] {
  interface Quantified {
    sentence: ClaimSentence;
    words: Set<string>;
    quantities: Map<string, Set<number>>;
    page: number;
  }

  const quantified: Quantified[] = [];
  pages.forEach((page, index) => {
    for (const sentence of extractClaimSentences(page)) {
      const quantities = measurementsOf(sentence.text);
      if (quantities.size === 0) continue;
      quantified.push({
        sentence,
        words: tokenizeWords(sentence.text),
        quantities,
        page: index,
      });
    }
  });

  // Same inverted-index approach as the negation pass, over the roughly one
  // sentence in three that carries a quantity at all.
  const postings = new Map<string, number[]>();
  quantified.forEach((q, i) => {
    for (const token of q.words) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [i]);
      else list.push(i);
    }
  });

  // Posting-list length is document frequency, so the index doubles as the
  // rarity measure. The floor keeps small corpora — and the unit tests —
  // from treating every token as common.
  const distinctiveCeiling = Math.max(
    2,
    Math.floor(quantified.length * DISTINCTIVE_MAX_DOCUMENT_FRACTION),
  );
  const isDistinctive = (token: string) =>
    (postings.get(token)?.length ?? 0) <= distinctiveCeiling;

  const conflicts: ConflictPair[] = [];
  const overlap = new Map<number, number>();
  const distinctive = new Map<number, number>();

  for (let i = 0; i < quantified.length; i++) {
    const a = quantified[i];
    if (a === undefined || a.words.size === 0) continue;

    overlap.clear();
    distinctive.clear();
    for (const token of a.words) {
      const rare = isDistinctive(token);
      for (const j of postings.get(token) ?? []) {
        // Each unordered pair is considered once.
        if (j <= i) continue;
        overlap.set(j, (overlap.get(j) ?? 0) + 1);
        if (rare) distinctive.set(j, (distinctive.get(j) ?? 0) + 1);
      }
    }

    for (const [j, shared] of overlap) {
      if (shared < MEASUREMENT_MIN_SHARED_TOKENS) continue;
      if ((distinctive.get(j) ?? 0) < MEASUREMENT_MIN_DISTINCTIVE_TOKENS) {
        continue;
      }
      const b = quantified[j];
      if (b === undefined || b.page === a.page) continue;

      const union = a.words.size + b.words.size - shared;
      if (union === 0) continue;
      const score = shared / union;
      if (score < MEASUREMENT_JACCARD_THRESHOLD) continue;

      // A contradiction is two statements about *the same subject*. Without
      // this the detector reports sibling entities that happen to share a
      // sentence shape — "the remaining 419 series sets were withdrawn in
      // 2011" against the same sentence about the 715 series — which is two
      // facts, not a disagreement.
      if (!sharesSubject(a.sentence, b.sentence, isDistinctive)) continue;

      const disagreement = measurementDisagreement(a.quantities, b.quantities);
      if (disagreement === null) continue;

      const first = a.page < b.page ? a : b;
      const second = a.page < b.page ? b : a;
      conflicts.push({
        a: first.sentence,
        b: second.sentence,
        jaccard: score,
        kind: "measurement",
        disagreement,
      });
    }
  }

  return conflicts;
}

function conflictFingerprint(conflicts: ConflictPair[]): string {
  const raw = conflicts.map((c) => pairKey(c.a, c.b)).join(";;");
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

function alreadyListed(
  existingBody: string,
  conflicts: ConflictPair[],
): boolean {
  const fp = conflictFingerprint(conflicts);
  if (existingBody.includes(`<!-- alexandria:contradiction-hash=${fp} -->`)) {
    return true;
  }
  // Legacy marker from earlier landings
  if (existingBody.includes(`<!-- contradiction-fp:`)) {
    return conflicts.every(
      (c) =>
        existingBody.includes(c.a.text) &&
        existingBody.includes(c.b.text) &&
        existingBody.includes(c.a.vaultPath) &&
        existingBody.includes(c.b.vaultPath),
    );
  }
  return false;
}

function fenceClaim(text: string): string {
  // Keep blockquotes safe: collapse newlines and neutralize nested quote markers.
  return text.replace(/\n/g, " ").replace(/^>/gm, "›").replace(/`/g, "'");
}

function buildReviewBody(conflicts: ConflictPair[]): string {
  const fp = conflictFingerprint(conflicts);
  const sections = conflicts.map((c, i) => {
    return [
      `### ${i + 1}. \`${c.a.vaultPath}\` vs \`${c.b.vaultPath}\``,
      "",
      `- **${c.a.pageTitle.replace(/[`*]/g, "")}** (\`${c.a.vaultPath}\`):`,
      `  > ${fenceClaim(c.a.text)}`,
      `- **${c.b.pageTitle.replace(/[`*]/g, "")}** (\`${c.b.vaultPath}\`):`,
      `  > ${fenceClaim(c.b.text)}`,
      "",
      c.disagreement !== undefined
        ? `_Disagrees on ${c.disagreement} — overlap ${c.jaccard.toFixed(2)}_`
        : `_Overlap (Jaccard): ${c.jaccard.toFixed(2)}_`,
    ].join("\n");
  });

  return [
    `<!-- alexandria:contradiction-hash=${fp} -->`,
    "",
    "# Contradiction review",
    "",
    "Detected conflicting claim-like statements across vault pages. Review and resolve manually.",
    "",
    `**Conflicts found:** ${conflicts.length}`,
    "",
    "## Conflicts",
    "",
    ...sections,
  ].join("\n");
}

/**
 * Build a create/update patch for `reviews/contradictions.md`, or null if
 * no conflicts / already listed (idempotent).
 */
export function buildContradictionReviewPatchFromConflicts(
  conflicts: ConflictPair[],
  pages: KnowledgePage[],
): KnowledgePatch | null {
  if (conflicts.length === 0) return null;

  const existing = pages.find((p) => p.vaultPath === CONTRADICTION_REVIEW_PATH);
  if (existing && alreadyListed(existing.body, conflicts)) {
    return null;
  }

  const now = new Date().toISOString();
  const body = buildReviewBody(conflicts);
  const wordCount = body.trim().split(/\s+/).filter(Boolean).length;

  const page: KnowledgePage = {
    id: existing?.id ?? newPageId(),
    schemaVersion: 1,
    kind: "synthesis",
    status: existing?.status ?? "draft",
    title: "Contradiction review",
    tags: ["librarian", "contradiction", "review"],
    sourceIds: existing?.sourceIds ?? [],
    claimIds: existing?.claimIds ?? [],
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    vaultPath: CONTRADICTION_REVIEW_PATH,
    body,
    wordCount,
  };

  const base = {
    id: newPatchId(),
    schemaVersion: 1 as const,
    state: "staged" as const,
    phase: "librarian" as const,
    targetPath: CONTRADICTION_REVIEW_PATH,
    proposedContent: serializePage(page),
    rationale: `Detected ${conflicts.length} possible contradiction(s) across vault pages`,
    createdAt: now,
    updatedAt: now,
  };

  if (existing) {
    return KnowledgePatchSchema.parse({
      ...base,
      op: "update",
      targetPageId: existing.id,
    });
  }

  return KnowledgePatchSchema.parse({
    ...base,
    op: "create",
  });
}

/**
 * Build a create/update patch for `reviews/contradictions.md`, or null if
 * no conflicts / already listed (idempotent). Uses page-text heuristics.
 * Prefer ClaimStore path via `buildContradictionReviewPatchFromConflicts`
 * when vault claims are available.
 */
export function buildContradictionReviewPatch(
  pages: KnowledgePage[],
): KnowledgePatch | null {
  return buildContradictionReviewPatchFromConflicts(
    detectConflictPairs(pages),
    pages,
  );
}
