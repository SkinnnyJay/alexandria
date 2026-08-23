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

/** Strong negation cues — bare "no" omitted (too noisy). */
const NEGATION_RE =
  /\b(not|never|neither|nor|without|cannot|can't|won't|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|contrary|opposite|false|incorrect|unlike|untrue)\b/i;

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
}

function tokenize(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  return new Set(tokens);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) {
    if (b.has(t)) intersection++;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function sharedContentCount(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) {
    if (b.has(t)) n++;
  }
  return n;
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

function opposingPolarity(a: ClaimSentence, b: ClaimSentence): boolean {
  return a.hasNegation !== b.hasNegation;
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

  type Indexed = { sentences: ClaimSentence[] };
  const indexed: Indexed[] = eligible.map((page) => ({
    sentences: extractClaimSentences(page),
  }));

  const conflicts: ConflictPair[] = [];

  for (let i = 0; i < indexed.length; i++) {
    const left = indexed[i];
    if (!left || left.sentences.length === 0) continue;
    for (let j = i + 1; j < indexed.length; j++) {
      const right = indexed[j];
      if (!right || right.sentences.length === 0) continue;

      for (const a of left.sentences) {
        const tokensA = tokenize(a.text);
        for (const b of right.sentences) {
          if (!opposingPolarity(a, b)) continue;
          const tokensB = tokenize(b.text);
          const score = jaccard(tokensA, tokensB);
          if (score < JACCARD_THRESHOLD) continue;
          if (
            sharedContentCount(tokensA, tokensB) < MIN_SHARED_CONTENT_TOKENS
          ) {
            continue;
          }
          conflicts.push({ a, b, jaccard: score });
        }
      }
    }
  }

  conflicts.sort((x, y) => {
    const kx = pairKey(x.a, x.b);
    const ky = pairKey(y.a, y.b);
    return kx < ky ? -1 : kx > ky ? 1 : 0;
  });

  return conflicts.slice(0, MAX_CONFLICTS_IN_REVIEW);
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
      `_Overlap (Jaccard): ${c.jaccard.toFixed(2)}_`,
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
