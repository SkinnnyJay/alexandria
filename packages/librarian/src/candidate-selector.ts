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
} from "@alexandria/domain";

import { CONTRADICTION_REVIEW_PATH } from "./contradiction.js";

export type MaintenanceReason =
  | "stale" // not updated in N days
  | "no-sources" // no sourceIds
  | "no-tags" // untagged
  | "too-short" // body < threshold words
  | "too-long" // body > threshold words, may need splitting
  | "duplicate-title" // another page has same or very similar title
  | "no-claims"; // claimIds is empty

export interface MaintenanceCandidate {
  page: KnowledgePage;
  reasons: MaintenanceReason[];
  priority: number; // 0-1, higher = more urgent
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

  const staleMs = staleThresholdDays * 24 * 60 * 60 * 1000;
  const now = Date.now();

  // Check for duplicate titles
  const titleMap = new Map<string, number>();
  for (const page of pages) {
    const normalized = page.title.toLowerCase().trim();
    titleMap.set(normalized, (titleMap.get(normalized) ?? 0) + 1);
  }

  const candidates: MaintenanceCandidate[] = [];

  for (const page of pages) {
    if (page.status === "archived") continue;
    // The contradiction review page is the librarian's own bookkeeping, not
    // knowledge to maintain. Left in, it is always a candidate (it has no
    // sources and no claims by construction), and the maintenance patch it
    // attracts collides with the review patch generated in the same pass —
    // two patches for one path, where the second reverts the first.
    if (page.vaultPath === CONTRADICTION_REVIEW_PATH) continue;

    const reasons: MaintenanceReason[] = [];
    let priority = 0;

    // Staleness
    const lastUpdate = new Date(page.updatedAt).getTime();
    if (now - lastUpdate > staleMs) {
      reasons.push("stale");
      const daysStale = (now - lastUpdate) / (24 * 60 * 60 * 1000);
      priority += Math.min(0.4, daysStale / (staleThresholdDays * 3));
    }

    // No sources
    if (page.sourceIds.length === 0) {
      reasons.push("no-sources");
      priority += 0.3;
    }

    // No tags
    if (page.tags.length === 0) {
      reasons.push("no-tags");
      priority += 0.1;
    }

    // Too short
    if (page.wordCount < shortWordThreshold) {
      reasons.push("too-short");
      priority += 0.2;
    }

    // Too long
    if (page.wordCount > longWordThreshold) {
      reasons.push("too-long");
      priority += 0.15;
    }

    // Duplicate title
    const normalized = page.title.toLowerCase().trim();
    if ((titleMap.get(normalized) ?? 0) > 1) {
      reasons.push("duplicate-title");
      priority += 0.5;
    }

    // No claims
    if (page.claimIds.length === 0) {
      reasons.push("no-claims");
      priority += 0.1;
    }

    if (reasons.length > 0) {
      candidates.push({ page, reasons, priority: Math.min(1, priority) });
    }
  }

  // Sort by priority descending, take top N
  return candidates
    .sort((a, b) => b.priority - a.priority)
    .slice(0, maxCandidates);
}
