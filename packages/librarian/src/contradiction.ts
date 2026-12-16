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

const MEASUREMENT_JACCARD_THRESHOLD = 0.6;
const MEASUREMENT_MIN_SHARED_TOKENS = 4;

const MEASUREMENT_MIN_DISTINCTIVE_TOKENS = 2;
const DISTINCTIVE_MAX_DOCUMENT_FRACTION = 0.01;

const MEASUREMENT_RE =
  /(\d[\d,]*(?:\.\d+)?)\s*(km\/h|mph|kW|MW|hp|mm|cm|km|kg|tonnes?|tons?|volts?|kV|ft|mi|lb|psi|Hz)\b/gi;

const YEAR_RE = /\b(1[5-9]\d{2}|20\d{2})\b/g;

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

// Unicode-aware: an ASCII split destroys accented words and fabricates matches.
const NON_WORD_RE = /[^\p{L}\p{N}]+/u;

function tokenizeWords(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(NON_WORD_RE)
      .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t)),
  );
}

// Different units are never merged, so km/h is not compared with mph.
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

const DESIGNATION_RE = /\b(class|type|series|model|mark)\s+(\d+)\b/gi;

// "Class 800" and "Class 801" are different subjects despite the shared words.
function namesDifferentDesignation(a: string, b: string): boolean {
  const designations = (text: string) => {
    const found = new Map<string, Set<string>>();
    for (const [, kind = "", id = ""] of text.matchAll(DESIGNATION_RE)) {
      const key = kind.toLowerCase();
      found.set(key, (found.get(key) ?? new Set()).add(id));
    }
    return found;
  };
  const right = designations(b);
  return [...designations(a)].some(([kind, ids]) => {
    const other = right.get(kind);
    return other !== undefined && ![...ids].some((id) => other.has(id));
  });
}

function sharesSubject(
  a: ClaimSentence,
  b: ClaimSentence,
  isDistinctive: (token: string) => boolean,
): boolean {
  const left = tokenizeWords(a.pageTitle);
  if (left.size === 0) return false;
  const right = tokenizeWords(b.pageTitle);
  const named = (c: ClaimSentence) => `${c.pageTitle}\n${c.text}`;
  if (namesDifferentDesignation(named(a), named(b))) return false;
  for (const token of left) {
    if (right.has(token) && isDistinctive(token)) return true;
  }
  return false;
}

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

  interface Candidate {
    sentence: ClaimSentence;
    tokens: Set<string>;
    page: number;
  }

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

  const postings = new Map<string, number[]>();
  negated.forEach((candidate, i) => {
    for (const token of candidate.tokens) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [i]);
      else list.push(i);
    }
  });

  const conflicts: ConflictPair[] = [];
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

      const union = a.tokens.size + b.tokens.size - shared;
      if (union === 0) continue;
      const score = shared / union;
      if (score < JACCARD_THRESHOLD) continue;

      // Earlier page first, so the rendered review page is stable.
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

  // Negations rank first so noisier numeric findings cannot push them off the capped page.
  const rank = (c: ConflictPair) => (c.kind === "negation" ? 0 : 1);
  conflicts.sort((x, y) => {
    if (rank(x) !== rank(y)) return rank(x) - rank(y);
    const kx = pairKey(x.a, x.b);
    const ky = pairKey(y.a, y.b);
    return kx < ky ? -1 : kx > ky ? 1 : 0;
  });

  return conflicts.slice(0, MAX_CONFLICTS_IN_REVIEW);
}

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

  const postings = new Map<string, number[]>();
  quantified.forEach((q, i) => {
    for (const token of q.words) {
      const list = postings.get(token);
      if (list === undefined) postings.set(token, [i]);
      else list.push(i);
    }
  });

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
  // Collapse newlines and neutralize nested quote markers to keep blockquotes safe.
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
