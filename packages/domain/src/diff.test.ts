/**
 * Unified diff tests.
 */
import { describe, it, expect } from "vitest";
import { unifiedDiff } from "./diff.js";

describe("unifiedDiff", () => {
  it("returns an empty string for identical input", () => {
    expect(unifiedDiff("a\nb\n", "a\nb\n", "pages/x.md")).toBe("");
  });

  it("renders a create as all additions", () => {
    const diff = unifiedDiff("", "line one\nline two\n", "pages/new.md");
    expect(diff).toContain("--- a/pages/new.md");
    expect(diff).toContain("+++ b/pages/new.md");
    expect(diff).toContain("+line one");
    expect(diff).toContain("+line two");
    expect(diff.split("\n").slice(2).join("\n")).not.toMatch(/^-/m);
  });

  it("renders a delete as all removals", () => {
    const diff = unifiedDiff("gone\n", "", "pages/old.md");
    expect(diff).toContain("-gone");
    expect(diff.split("\n").slice(2).join("\n")).not.toMatch(/^\+/m);
  });

  it("marks a single changed line and keeps surrounding context", () => {
    const before = ["a", "b", "c", "d", "e", "f", "g", "h", "i"].join("\n");
    const after = ["a", "b", "c", "d", "CHANGED", "f", "g", "h", "i"].join(
      "\n",
    );
    const diff = unifiedDiff(before, after, "pages/x.md");
    expect(diff).toContain("-e");
    expect(diff).toContain("+CHANGED");
    // 3 lines of context either side are kept; the outer lines are not.
    const body = diff.split("\n").slice(2);
    expect(body).toContain(" d");
    expect(body).toContain(" b");
    expect(body).not.toContain(" a");
    expect(body).not.toContain(" i");
  });

  it("emits one hunk header per changed region", () => {
    const before = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    const after = before
      .split("\n")
      .map((l, i) => (i === 2 || i === 25 ? `${l}!` : l))
      .join("\n");
    const diff = unifiedDiff(before, after, "pages/x.md");
    expect(diff.match(/^@@ /gm)).toHaveLength(2);
  });

  it("counts hunk lines correctly", () => {
    const diff = unifiedDiff("a\nb\nc\n", "a\nB\nc\n", "pages/x.md");
    // 3 old lines (a, b, c) and 3 new lines (a, B, c) in one hunk.
    expect(diff).toContain("@@ -1,3 +1,3 @@");
  });

  it("ignores a trailing newline difference only at the end", () => {
    expect(unifiedDiff("a\nb", "a\nb\n", "pages/x.md")).toBe("");
  });
});

describe("large pages", () => {
  const lines = (n: number, prefix = "line") =>
    Array.from({ length: n }, (_, i) => `${prefix} ${i}`).join("\n");

  it("stays fast when one line changes in a large page", () => {
    // The naive LCS table is O(n·m): 12k lines cost ~5.8s and ~1GB before
    // common prefix/suffix trimming.
    const before = lines(12_000);
    const after = before.replace("line 500", "line 500 CHANGED");

    const started = Date.now();
    const diff = unifiedDiff(before, after, "pages/big.md");
    const elapsed = Date.now() - started;

    expect(diff).toContain("+line 500 CHANGED");
    expect(diff).toContain("-line 500");
    expect(diff.match(/^@@ /gm)).toHaveLength(1);
    expect(elapsed).toBeLessThan(1000);
  });

  it("stays fast when the librarian appends to a very long page", () => {
    // splitLongPageWorkflow only ever runs on the biggest pages in the vault.
    const before = lines(20_000);
    const after = `${before}\n\n> Librarian note: split recommended.`;

    const started = Date.now();
    const diff = unifiedDiff(before, after, "pages/huge.md");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(diff).toContain("+> Librarian note: split recommended.");
    expect(diff).not.toContain("-line ");
  });

  it("degrades to a wholesale replacement rather than exhausting memory", () => {
    const before = lines(5_000, "alpha");
    const after = lines(5_000, "beta");

    const started = Date.now();
    const diff = unifiedDiff(before, after, "pages/rewritten.md");
    expect(Date.now() - started).toBeLessThan(2000);

    // Every old line removed, every new line added — coarse, but honest and
    // still a valid diff.
    expect(diff.match(/^-alpha /gm)).toHaveLength(5_000);
    expect(diff.match(/^\+beta /gm)).toHaveLength(5_000);
  });

  it("keeps line numbers correct after trimming the shared prefix", () => {
    const before = ["a", "b", "c", "d", "e", "f"].join("\n");
    const after = ["a", "b", "c", "D", "e", "f"].join("\n");
    const diff = unifiedDiff(before, after, "pages/x.md");
    // 3 context lines before the change start the hunk at line 1.
    expect(diff).toContain("@@ -1,6 +1,6 @@");
  });
});
