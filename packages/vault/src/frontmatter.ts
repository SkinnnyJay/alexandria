/**
 * Frontmatter parsing and serialization for vault Markdown pages.
 * All functions are pure — no I/O.
 *
 * @packageDocumentation
 */
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { appError, err, ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { PageFrontmatter, KnowledgePageSchema } from "@alexandria/contracts";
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
export function parseFrontmatter(
  markdown: string,
): Result<ParsedFrontmatter> {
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
    return err(appError("PAGE_VALIDATION_FAILED", `Invalid YAML frontmatter: ${msg}`));
  }

  const parsed = PageFrontmatter.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => i.message).join("; ");
    return err(
      appError("PAGE_VALIDATION_FAILED", `Frontmatter schema validation failed: ${issues}`),
    );
  }

  return ok({ frontmatter: parsed.data, body });
}

/**
 * Serialize a `KnowledgePage` back to a Markdown string (frontmatter + body).
 */
export function serializePage(page: KnowledgePage): string {
  const { body, ...frontmatter } = page;
  delete (frontmatter as Partial<KnowledgePage>).wordCount;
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
    return err(appError("PAGE_VALIDATION_FAILED", `Page validation failed: ${issues}`));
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
