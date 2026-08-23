import { describe, it, expect } from "vitest";
import {
  parseFrontmatter,
  serializePage,
  countWords,
  buildPage,
} from "./frontmatter.js";
import type { KnowledgePage } from "@alexandria/contracts";
import { newPageId } from "@alexandria/domain";

const now = new Date().toISOString();

function makeValidMarkdown(id: string): string {
  return `---
id: ${id}
kind: concept
status: published
title: Test Page
tags:
  - testing
sourceIds: []
claimIds: []
createdAt: ${now}
updatedAt: ${now}
vaultPath: concepts/test.md
schemaVersion: 1
---
This is the body.

It has multiple paragraphs.`;
}

describe("parseFrontmatter", () => {
  it("parses valid frontmatter and returns correct body", () => {
    const markdown = makeValidMarkdown(newPageId());
    const result = parseFrontmatter(markdown);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.frontmatter.title).toBe("Test Page");
    expect(result.value.frontmatter.kind).toBe("concept");
    expect(result.value.body).toContain("This is the body.");
  });

  it("returns error when frontmatter is missing", () => {
    const result = parseFrontmatter("No frontmatter here.");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAGE_VALIDATION_FAILED");
  });

  it("returns error for invalid YAML", () => {
    const result = parseFrontmatter("---\n: invalid: yaml: [\n---\nbody");
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAGE_VALIDATION_FAILED");
  });

  it("returns error when frontmatter fails schema validation", () => {
    const bad = `---
title: Missing required fields
---
body`;
    const result = parseFrontmatter(bad);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("PAGE_VALIDATION_FAILED");
  });
});

describe("serializePage / round-trip", () => {
  it("produces a parseable document identical to the original", () => {
    const markdown = makeValidMarkdown(newPageId());
    const parsed = parseFrontmatter(markdown);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    expect(page.ok).toBe(true);
    if (!page.ok) return;

    const serialized = serializePage(page.value);
    const reparsed = parseFrontmatter(serialized);
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) return;

    expect(reparsed.value.frontmatter.id).toBe(parsed.value.frontmatter.id);
    expect(reparsed.value.frontmatter.title).toBe(
      parsed.value.frontmatter.title,
    );
    expect(reparsed.value.body).toBe(parsed.value.body);
  });

  it("serializes and re-parses to identical frontmatter fields", () => {
    const id = newPageId();
    const page: KnowledgePage = {
      id,
      kind: "concept",
      status: "draft",
      title: "My Page",
      tags: ["foo", "bar"],
      sourceIds: [],
      claimIds: [],
      createdAt: now,
      updatedAt: now,
      vaultPath: "concepts/my-page.md",
      schemaVersion: 1,
      body: "Hello world.",
      wordCount: 2,
    };

    const serialized = serializePage(page);
    const reparsed = parseFrontmatter(serialized);
    expect(reparsed.ok).toBe(true);
    if (!reparsed.ok) return;
    expect(reparsed.value.frontmatter.id).toBe(id);
    expect(reparsed.value.frontmatter.tags).toEqual(["foo", "bar"]);
  });
});

describe("countWords", () => {
  it("counts words correctly", () => {
    expect(countWords("hello world")).toBe(2);
    expect(countWords("  hello   world  ")).toBe(2);
    expect(countWords("one")).toBe(1);
    expect(countWords("")).toBe(0);
    expect(countWords("   ")).toBe(0);
  });

  it("handles multi-line text", () => {
    expect(countWords("foo\nbar\nbaz")).toBe(3);
  });
});

describe("frontmatter keys Alexandria does not own", () => {
  const withExtras = [
    "---",
    "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
    "kind: concept",
    "status: published",
    "title: Imported Page",
    "tags: []",
    "sourceIds: []",
    "claimIds: []",
    "createdAt: 2026-01-01T00:00:00.000Z",
    "updatedAt: 2026-01-01T00:00:00.000Z",
    "vaultPath: concepts/imported.md",
    "schemaVersion: 1",
    "author: jane",
    "aliases:",
    "  - foo",
    "  - bar",
    "reviewed: true",
    "---",
    "Body text.",
  ].join("\n");

  it("survive a parse → serialize round trip", () => {
    // The migrator deliberately preserves unknown keys, and a hand-authored
    // vault page can carry anything. Rewriting one tag must not delete them.
    const parsed = parseFrontmatter(withExtras);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    expect(page.ok).toBe(true);
    if (!page.ok) return;

    const out = serializePage(page.value);
    expect(out).toContain("author: jane");
    expect(out).toContain("- foo");
    expect(out).toContain("- bar");
    expect(out).toContain("reviewed: true");
  });

  it("survive a rewrite of a canonical field", () => {
    const parsed = parseFrontmatter(withExtras);
    if (!parsed.ok) throw new Error("expected ok");
    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!page.ok) throw new Error("expected ok");

    const out = serializePage({ ...page.value, tags: ["normalized"] });
    expect(out).toContain("- normalized");
    expect(out).toContain("author: jane");
  });

  it("re-parse of the serialized page yields the same extras", () => {
    const parsed = parseFrontmatter(withExtras);
    if (!parsed.ok) throw new Error("expected ok");
    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!page.ok) throw new Error("expected ok");

    const round = parseFrontmatter(serializePage(page.value));
    if (!round.ok) throw new Error("expected ok");
    expect(round.value.frontmatter.extraFrontmatter).toEqual({
      author: "jane",
      aliases: ["foo", "bar"],
      reviewed: true,
    });
  });

  it("does not invent an extras key for a page that has none", () => {
    const plain = withExtras
      .replace("author: jane\n", "")
      .replace("aliases:\n  - foo\n  - bar\n", "")
      .replace("reviewed: true\n", "");
    const parsed = parseFrontmatter(plain);
    if (!parsed.ok) throw new Error("expected ok");
    expect(parsed.value.frontmatter.extraFrontmatter).toBeUndefined();
    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!page.ok) throw new Error("expected ok");
    expect(serializePage(page.value)).not.toContain("extraFrontmatter");
  });
});

describe("a user's own wordCount key", () => {
  const withUserWordCount = [
    "---",
    "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
    "kind: concept",
    "status: published",
    "title: Imported",
    "tags: []",
    "sourceIds: []",
    "claimIds: []",
    "createdAt: 2026-01-01T00:00:00.000Z",
    "updatedAt: 2026-01-01T00:00:00.000Z",
    "vaultPath: concepts/imported.md",
    "schemaVersion: 1",
    "wordCount: 1200",
    "---",
    "Body.",
  ].join("\n");

  it("survives the round trip", () => {
    // `wordCount` is derived by Alexandria and never written back — but it is
    // not an Alexandria frontmatter key, so an Obsidian plugin's `wordCount:`
    // arrives as an extra and must not be swept up by that deletion.
    const parsed = parseFrontmatter(withUserWordCount);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.frontmatter.extraFrontmatter).toEqual({
      wordCount: 1200,
    });

    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!page.ok) throw new Error("expected ok");
    expect(serializePage(page.value)).toContain("wordCount: 1200");
  });

  it("does not emit a derived wordCount when the user has none", () => {
    const plain = withUserWordCount.replace("wordCount: 1200\n", "");
    const parsed = parseFrontmatter(plain);
    if (!parsed.ok) throw new Error("expected ok");
    const page = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!page.ok) throw new Error("expected ok");
    expect(serializePage(page.value)).not.toContain("wordCount");
  });
});

describe("a file that uses the carrier's own key name", () => {
  const page = (value: string) =>
    [
      "---",
      "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
      "kind: concept",
      "status: published",
      "title: Odd",
      "tags: []",
      "sourceIds: []",
      "claimIds: []",
      "createdAt: 2026-01-01T00:00:00.000Z",
      "updatedAt: 2026-01-01T00:00:00.000Z",
      "vaultPath: concepts/odd.md",
      "schemaVersion: 1",
      `extraFrontmatter: ${value}`,
      "---",
      "Body.",
    ].join("\n");

  it("loads a page whose extraFrontmatter is a scalar", () => {
    // The carrier is an in-memory field, not a file key. Validating a file's
    // value against it would reject a page that loaded fine before the field
    // existed — and `listPages` silently skips pages it cannot parse.
    const parsed = parseFrontmatter(page("draft"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.frontmatter.extraFrontmatter).toEqual({
      extraFrontmatter: "draft",
    });
  });

  it("round-trips it back as the same literal key", () => {
    const parsed = parseFrontmatter(page("draft"));
    if (!parsed.ok) throw new Error("expected ok");
    const built = buildPage(parsed.value.frontmatter, parsed.value.body);
    if (!built.ok) throw new Error("expected ok");
    expect(serializePage(built.value)).toContain("extraFrontmatter: draft");
  });
});
