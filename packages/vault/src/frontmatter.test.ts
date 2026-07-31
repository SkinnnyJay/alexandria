import { describe, it, expect } from "vitest";
import { parseFrontmatter, serializePage, countWords, buildPage } from "./frontmatter.js";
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
    expect(reparsed.value.frontmatter.title).toBe(parsed.value.frontmatter.title);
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
