/**
 * Frontmatter parsing and serialization for vault Markdown pages.
 * All functions are pure — no I/O.
 *
 * @packageDocumentation
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { appError, err, ok, ErrorCode } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import {
  PageFrontmatter,
  KnowledgePageSchema,
  CANONICAL_FRONTMATTER_KEYS,
} from "@alexandria/contracts";
import type { KnowledgePage } from "@alexandria/contracts";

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
        ErrorCode.enum.PAGE_VALIDATION_FAILED,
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
      appError(
        ErrorCode.enum.PAGE_VALIDATION_FAILED,
        `Invalid YAML frontmatter: ${msg}`,
      ),
    );
  }

  // A file key literally named `extraFrontmatter` round-trips like any unknown key.
  const parsed = PageFrontmatter.safeParse(withoutCarrier(raw));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.message).join("; ");
    return err(
      appError(
        ErrorCode.enum.PAGE_VALIDATION_FAILED,
        `Frontmatter schema validation failed: ${issues}`,
      ),
    );
  }

  // Zod strips unknown keys; carry them or a rewrite deletes the user's frontmatter.
  const extraFrontmatter = collectExtraKeys(raw);

  return ok({
    frontmatter:
      extraFrontmatter === undefined
        ? parsed.data
        : { ...parsed.data, extraFrontmatter },
    body,
  });
}

function withoutCarrier(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const rest: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  delete rest.extraFrontmatter;
  return rest;
}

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
  // Drop derived `wordCount` before merging extras, so a user's own `wordCount:` survives.
  delete (canonical as Partial<KnowledgePage>).wordCount;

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
      appError(
        ErrorCode.enum.PAGE_VALIDATION_FAILED,
        `Page validation failed: ${issues}`,
      ),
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
