/**
 * KnowledgePage: a Git-backed Markdown file in the vault.
 * The canonical representation for a piece of knowledge.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { PageId, SourceId, ClaimId } from "@alexandria/domain";
import { PageKind, PageStatus } from "@alexandria/domain";

// ── Frontmatter ───────────────────────────────────────────────────────────────

/**
 * The frontmatter keys Alexandria owns and understands.
 *
 * Split out from `PageFrontmatter` so the parser can tell an Alexandria key
 * from someone else's: anything not listed here is preserved verbatim rather
 * than dropped (see `extraFrontmatter`).
 */
const CanonicalFrontmatter = z.object({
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

/** Names of the keys Alexandria owns; everything else is someone else's. */
export const CANONICAL_FRONTMATTER_KEYS: readonly string[] = Object.keys(
  CanonicalFrontmatter.shape,
);

export const PageFrontmatter = CanonicalFrontmatter.extend({
  /**
   * Frontmatter Alexandria did not write, kept so a rewrite does not delete
   * it. Populated only by `parseFrontmatter` and flattened back into the YAML
   * by `serializePage` — never a literal `extraFrontmatter:` key in a file.
   *
   * Values round-trip through the YAML parser, so they are preserved as
   * *values*, not byte-for-byte: an integer beyond `Number.MAX_SAFE_INTEGER`
   * loses precision, `0o755` comes back as `493`, and `1.10` as `1.1`.
   *
   * The vault is the user's Markdown, not Alexandria's private format: a
   * migrated page carrying `author:` or `aliases:` must survive the librarian
   * normalizing one tag.
   */
  extraFrontmatter: z.record(z.string(), z.unknown()).optional(),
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
