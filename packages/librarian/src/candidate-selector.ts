/**
 * Librarian candidate selection: determines which pages need maintenance attention.
 *
 * @packageDocumentation
 */
import type { KnowledgePage } from "@alexandria/contracts";
import {
  STUB_WORD_THRESHOLD,
  LONG_PAGE_WORD_THRESHOLD,
  STALE_THRESHOLD_DAYS,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  PageStatus,
} from "@alexandria/domain";

import { CONTRADICTION_REVIEW_PATH } from "./contradiction.js";
import { REASON } from "./reasons.js";

export type MaintenanceReason = (typeof REASON)[keyof typeof REASON];

export interface MaintenanceCandidate {
  page: KnowledgePage;
  reasons: MaintenanceReason[];
  priority: number;
}

export interface CandidateSelectionOptions {
  /** Days since last update before marking stale */
  staleThresholdDays?: number;
  /** Words below which a page is "too short" */
  shortWordThreshold?: number;
  /** Words above which a page is "too long" and may need splitting */
  longWordThreshold?: number;
  /** Maximum number of candidates to return */
  maxCandidates?: number;
}

const MS_PER_DAY = 86_400_000;
/** A page this many thresholds old reaches the staleness cap. */
const STALENESS_SATURATION = 3;
const MAX_STALE_PRIORITY = 0.4;
const MAX_PRIORITY = 1;
const PRIORITY = {
  noSources: 0.3,
  noTags: 0.1,
  tooShort: 0.2,
  tooLong: 0.15,
  duplicateTitle: 0.5,
  noClaims: 0.1,
} as const;

interface Thresholds {
  staleThresholdDays: number;
  shortWordThreshold: number;
  longWordThreshold: number;
}

type Finding = [MaintenanceReason, number];

function normalizeTitle(page: KnowledgePage): string {
  return page.title.toLowerCase().trim();
}

function staleness(page: KnowledgePage, days: number, now: number): Finding[] {
  const age = now - new Date(page.updatedAt).getTime();
  if (age <= days * MS_PER_DAY) return [];
  const weight = age / MS_PER_DAY / (days * STALENESS_SATURATION);
  return [[REASON.stale, Math.min(MAX_STALE_PRIORITY, weight)]];
}

function assess(
  page: KnowledgePage,
  limits: Thresholds,
  isDuplicate: boolean,
  now: number,
): Finding[] {
  const checks: Array<[boolean, keyof typeof PRIORITY]> = [
    [page.sourceIds.length === 0, "noSources"],
    [page.tags.length === 0, "noTags"],
    [page.wordCount < limits.shortWordThreshold, "tooShort"],
    [page.wordCount > limits.longWordThreshold, "tooLong"],
    [isDuplicate, "duplicateTitle"],
    [page.claimIds.length === 0, "noClaims"],
  ];
  return [
    ...staleness(page, limits.staleThresholdDays, now),
    ...checks
      .filter(([failed]) => failed)
      .map(([, key]): Finding => [REASON[key], PRIORITY[key]]),
  ];
}

function countTitles(pages: KnowledgePage[]): Map<string, number> {
  const titles = new Map<string, number>();
  for (const page of pages) {
    const title = normalizeTitle(page);
    titles.set(title, (titles.get(title) ?? 0) + 1);
  }
  return titles;
}

export function selectMaintenanceCandidates(
  pages: KnowledgePage[],
  options: CandidateSelectionOptions = {},
): MaintenanceCandidate[] {
  const {
    staleThresholdDays = STALE_THRESHOLD_DAYS,
    shortWordThreshold = STUB_WORD_THRESHOLD,
    longWordThreshold = LONG_PAGE_WORD_THRESHOLD,
    maxCandidates = DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  } = options;
  const limits = {
    staleThresholdDays,
    shortWordThreshold,
    longWordThreshold,
  };
  const now = Date.now();
  const titles = countTitles(pages);

  const candidates: MaintenanceCandidate[] = [];
  for (const page of pages) {
    if (page.status === PageStatus.enum.archived) continue;
    // Skip the librarian's own review page; maintaining it would collide with the review patch.
    if (page.vaultPath === CONTRADICTION_REVIEW_PATH) continue;

    const isDuplicate = (titles.get(normalizeTitle(page)) ?? 0) > 1;
    const findings = assess(page, limits, isDuplicate, now);
    if (findings.length === 0) continue;
    const priority = findings.reduce((sum, [, weight]) => sum + weight, 0);
    candidates.push({
      page,
      reasons: findings.map(([reason]) => reason),
      priority: Math.min(MAX_PRIORITY, priority),
    });
  }

  return candidates
    .sort((a, b) => b.priority - a.priority)
    .slice(0, maxCandidates);
}
