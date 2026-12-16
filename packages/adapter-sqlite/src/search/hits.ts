import type {
  RetrievalHit,
  RetrievalQuery,
  RetrievalResult,
} from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";
import type Database from "better-sqlite3";
import type { PageMetaRow } from "./rows.js";
import { selectPageMeta } from "./rows.js";

const FALLBACK_EXCERPT_CHARS = 120;

export interface RankedResults {
  query: RetrievalQuery;
  scores: Map<string, number>;
  lexicalRankById: Map<string, number>;
  vectorRankById: Map<string, number>;
  excerptById: Map<string, string>;
  usedVector: boolean;
  start: number;
}

export function emptyResult(
  query: RetrievalQuery,
  start: number,
): RetrievalResult {
  return {
    query: query.query,
    hits: [],
    totalFound: 0,
    durationMs: Date.now() - start,
    usedVector: false,
  };
}

/** Malformed JSON in the read model degrades to an empty list. */
function parseStringList(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as string[]) : [];
  } catch {
    return [];
  }
}

function fallbackExcerpt(body: string): string {
  return body.length > FALLBACK_EXCERPT_CHARS
    ? `${body.slice(0, FALLBACK_EXCERPT_CHARS)}...`
    : body;
}

function toHit(
  meta: PageMetaRow,
  score: number,
  ranked: RankedResults,
): RetrievalHit {
  const pageId = meta.page_id;
  const hit: RetrievalHit = {
    pageId: pageId as PageId,
    vaultPath: meta.vault_path,
    title: meta.title,
    excerpt: ranked.excerptById.get(pageId) ?? fallbackExcerpt(meta.body),
    score,
    tags: parseStringList(meta.tags),
    sourceIds: parseStringList(meta.source_ids),
  };
  const lexicalRank = ranked.lexicalRankById.get(pageId);
  if (lexicalRank !== undefined) {
    hit.lexicalRank = lexicalRank;
  }
  const vectorRank = ranked.vectorRankById.get(pageId);
  if (vectorRank !== undefined) {
    hit.vectorRank = vectorRank;
  }
  return hit;
}

function passesFilters(hit: RetrievalHit, kind: string, query: RetrievalQuery) {
  const kinds: readonly string[] = query.kinds ?? [];
  if (kinds.length > 0 && !kinds.includes(kind)) return false;
  if (hit.score < (query.minScore ?? 0)) return false;
  return (query.tags ?? []).every((t) => hit.tags.includes(t));
}

export function buildResult(
  db: Database.Database,
  ranked: RankedResults,
): RetrievalResult {
  const { query, scores, usedVector, start } = ranked;
  const pageIds = [...scores.keys()];
  const metaById = selectPageMeta(db, pageIds);

  const hits = pageIds.flatMap((pageId) => {
    const meta = metaById.get(pageId);
    if (meta === undefined) return [];
    const hit = toHit(meta, scores.get(pageId) ?? 0, ranked);
    return passesFilters(hit, meta.kind, query) ? [hit] : [];
  });
  hits.sort((a, b) => b.score - a.score);

  return {
    query: query.query,
    hits: hits.slice(0, query.topK),
    totalFound: hits.length,
    durationMs: Date.now() - start,
    usedVector,
  };
}
