import type { RetrievalQuery } from "@alexandria/contracts";
import type Database from "better-sqlite3";
import { allOf, metadataConditions, placeholders } from "../sql.js";

export type FtsRow = {
  page_id: string;
  rank: number;
  vault_path: string;
  title: string;
  excerpt: string;
  tags: string;
  source_ids: string;
  kind: string;
};

export type PageMetaRow = {
  page_id: string;
  vault_path: string;
  title: string;
  body: string;
  tags: string;
  source_ids: string;
  kind: string;
};

// Filter in SQL so tag/kind searches are not starved by an over-fetch window.
export function selectFtsRows(
  db: Database.Database,
  query: RetrievalQuery,
  ftsQuery: string,
  limit: number,
): FtsRow[] {
  const filter = metadataConditions(query);
  const conditions = ["pages_fts MATCH ?", ...filter.conditions];
  return db
    .prepare<Array<string | number>, FtsRow>(
      `SELECT
         pf.page_id,
         pf.rank,
         p.vault_path,
         p.title,
         snippet(pages_fts, -1, '', '', '...', 20) AS excerpt,
         p.tags,
         p.source_ids,
         p.kind
       FROM pages_fts pf
       JOIN pages p ON p.rowid = pf.rowid
       WHERE ${allOf(conditions)}
       ORDER BY pf.rank
       LIMIT ?`,
    )
    .all(ftsQuery, ...filter.parameters, limit);
}

export function selectPageMeta(
  db: Database.Database,
  pageIds: string[],
): Map<string, PageMetaRow> {
  if (pageIds.length === 0) return new Map();
  const metas = db
    .prepare<string[], PageMetaRow>(
      `SELECT page_id, vault_path, title, body, tags, source_ids, kind
       FROM pages
       WHERE page_id IN (${placeholders(pageIds)})`,
    )
    .all(...pageIds);
  return new Map(metas.map((m) => [m.page_id, m]));
}
