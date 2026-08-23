/**
 * Frontmatter parsing and serialization for vault Markdown pages.
 * All functions are pure — no I/O.
 *
 * @packageDocumentation
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import {
  PageFrontmatter,
  KnowledgePageSchema,
  CANONICAL_FRONTMATTER_KEYS,
} from "@alexandria/contracts";
import type { KnowledgePage } from "@alexandria/contracts";

// Matches `---\n<yaml>\n---` with optional trailing newline before body.
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

export interface ParsedFrontmatter {
  frontmatter: PageFrontmatter;
  body: string;
}

/**
 * Parse YAML frontmatter from a Markdown string.
 * Returns the validated `PageFrontmatter` and the body text separately.
 */
export function parseFrontmatter(markdown: string): Result<ParsedFrontmatter> {
  const match = FRONTMATTER_RE.exec(markdown);
  if (match === null) {
    return err(
      appError(
        "PAGE_VALIDATION_FAILED",
        "Markdown file is missing YAML frontmatter delimited by ---",
      ),
    );
  }

  const yamlText = match[1] ?? "";
  const body = (match[2] ?? "").trimEnd();

  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return err(
      appError("PAGE_VALIDATION_FAILED", `Invalid YAML frontmatter: ${msg}`),
    );
  }

  // `extraFrontmatter` is Alexandria's in-memory carrier, never a key it
  // writes. A file that happens to use that name is treated like any other
  // unknown key and round-trips as one — validating the file's value against
  // the carrier's schema would reject a page that used to load fine.
  const parsed = PageFrontmatter.safeParse(withoutCarrier(raw));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.message).join("; ");
    return err(
      appError(
        "PAGE_VALIDATION_FAILED",
        `Frontmatter schema validation failed: ${issues}`,
      ),
    );
  }

  // Zod strips unknown keys, so without this the first rewrite of a page
  // silently deletes every frontmatter key Alexandria does not own — and the
  // page belongs to the user, not to Alexandria.
  const extraFrontmatter = collectExtraKeys(raw);

  return ok({
    frontmatter:
      extraFrontmatter === undefined
        ? parsed.data
        : { ...parsed.data, extraFrontmatter },
    body,
  });
}

/** `raw` without a literal `extraFrontmatter` key, which is not a file key. */
function withoutCarrier(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const rest: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  delete rest["extraFrontmatter"];
  return rest;
}

/** Frontmatter keys that are not Alexandria's, or undefined when there are none. */
function collectExtraKeys(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return undefined;
  }
  const canonical = new Set(CANONICAL_FRONTMATTER_KEYS);
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!canonical.has(key)) extra[key] = value;
  }
  return Object.keys(extra).length > 0 ? extra : undefined;
}

/**
 * Serialize a `KnowledgePage` back to a Markdown string (frontmatter + body).
 */
export function serializePage(page: KnowledgePage): string {
  const { body, extraFrontmatter, ...canonical } = page;
  // Derived from the body on every read, so it is not written back. Dropped
  // from the canonical half *before* the extras are merged: `wordCount` is not
  // an Alexandria frontmatter key, so a user's own `wordCount:` arrives in
  // `extraFrontmatter` and deleting after the merge would eat theirs too.
  delete (canonical as Partial<KnowledgePage>).wordCount;

  // Extras are flattened back to top-level keys: `extraFrontmatter` is a
  // carrier in memory, never a key in a file.
  const frontmatter: Record<string, unknown> = {
    ...canonical,
    ...(extraFrontmatter ?? {}),
  };
  const yaml = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd();
  return `---\n${yaml}\n---\n${body}`;
}

/**
 * Build a full `KnowledgePage` from parsed frontmatter + body.
 * Validates with `KnowledgePageSchema`.
 */
export function buildPage(
  frontmatter: PageFrontmatter,
  body: string,
): Result<KnowledgePage> {
  const candidate = {
    ...frontmatter,
    body,
    wordCount: countWords(body),
  };
  const parsed = KnowledgePageSchema.safeParse(candidate);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.message).join("; ");
    return err(
      appError("PAGE_VALIDATION_FAILED", `Page validation failed: ${issues}`),
    );
  }
  return ok(parsed.data);
}

/**
 * Count words in a text string (split on whitespace).
 */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}
