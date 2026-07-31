/**
 * KnowledgePage: a Git-backed Markdown file in the vault.
 * The canonical representation for a piece of knowledge.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import {
  PageId,
  SourceId,
  ClaimId,
} from "@alexandria/domain";
import { PageKind, PageStatus } from "@alexandria/domain";

// ── Frontmatter ───────────────────────────────────────────────────────────────

export const PageFrontmatter = z.object({
  id: PageId,
  kind: PageKind,
  status: PageStatus,
  title: z.string().min(1),
  /** Lowercase, hyphenated tags */
  tags: z.array(z.string()).default([]),
  /** IDs of sources this page is derived from */
  sourceIds: z.array(SourceId).default([]),
  /** IDs of claims synthesized into this page */
  claimIds: z.array(ClaimId).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  /** Vault-relative path this page lives at */
  vaultPath: z.string().min(1),
  schemaVersion: z.literal(1),
});
export type PageFrontmatter = z.infer<typeof PageFrontmatter>;

// ── Full page (frontmatter + body) ─────────────────────────────────────────────

export const KnowledgePageSchema = PageFrontmatter.extend({
  /** Raw Markdown body (without frontmatter) */
  body: z.string(),
  /** Word count of body (approximate) */
  wordCount: z.number().int().nonnegative(),
});
export type KnowledgePage = z.infer<typeof KnowledgePageSchema>;
