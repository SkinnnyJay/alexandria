import { describe, it, expect } from "vitest";
import { newSourceId, newSourceRevisionId } from "@alexandria/domain";
import type { SourceRevision } from "@alexandria/contracts";
import { unwrap } from "@alexandria/errors";
import { OfflineCompiler } from "./offline-compiler.js";

function makeRevision(rawText: string): SourceRevision {
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId: newSourceId(),
    rawText,
    contentHash: "a".repeat(64),
    byteSize: Buffer.byteLength(rawText, "utf-8"),
    fetchedAt: new Date().toISOString(),
    metadata: {},
  };
}

const LONG_TEXT = Array.from({ length: 1100 }, (_, i) => `word${i}`).join(" ");

describe("OfflineCompiler", () => {
  const compiler = new OfflineCompiler();

  describe("extractEvidence", () => {
    it("splits long text into multiple chunks", async () => {
      const revision = makeRevision(LONG_TEXT);
      const result = await compiler.extractEvidence(revision);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.length).toBeGreaterThan(1);
    });

    it("each chunk has correct sourceId and revisionId", async () => {
      const revision = makeRevision("one two three");
      const result = await compiler.extractEvidence(revision);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      for (const evd of result.value) {
        expect(evd.sourceId).toBe(revision.sourceId);
        expect(evd.revisionId).toBe(revision.id);
      }
    });

    it("each chunk has non-negative offsets and end > start", async () => {
      const revision = makeRevision(LONG_TEXT);
      const result = await compiler.extractEvidence(revision);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      for (const evd of result.value) {
        expect(evd.offsetStart).toBeGreaterThanOrEqual(0);
        expect(evd.offsetEnd).toBeGreaterThan(evd.offsetStart);
      }
    });

    it("returns a single chunk for short text", async () => {
      const revision = makeRevision("Short piece of text.");
      const result = await compiler.extractEvidence(revision);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toHaveLength(1);
    });
  });

  describe("extractClaims", () => {
    it("returns one claim per evidence item", async () => {
      const revision = makeRevision(LONG_TEXT);
      const evdResult = await compiler.extractEvidence(revision);
      expect(evdResult.ok).toBe(true);
      if (!evdResult.ok) return;

      const claimsResult = await compiler.extractClaims(evdResult.value);
      expect(claimsResult.ok).toBe(true);
      if (!claimsResult.ok) return;

      expect(claimsResult.value).toHaveLength(evdResult.value.length);
    });

    it("each claim has status=supported and confidence=0.8", async () => {
      const revision = makeRevision("Simple text. Another sentence here.");
      const evdResult = await compiler.extractEvidence(revision);
      expect(evdResult.ok).toBe(true);
      if (!evdResult.ok) return;

      const claimsResult = await compiler.extractClaims(evdResult.value);
      expect(claimsResult.ok).toBe(true);
      if (!claimsResult.ok) return;

      for (const claim of claimsResult.value) {
        expect(claim.status).toBe("supported");
        expect(claim.confidence).toBe(0.8);
      }
    });
  });

  describe("generatePatch", () => {
    it("produces a KnowledgePatch with state=staged", async () => {
      const revision = makeRevision("Some text. A sentence about knowledge.");
      const evdResult = await compiler.extractEvidence(revision);
      expect(evdResult.ok).toBe(true);
      if (!evdResult.ok) return;

      const claimsResult = await compiler.extractClaims(evdResult.value);
      expect(claimsResult.ok).toBe(true);
      if (!claimsResult.ok) return;

      const patchResult = await compiler.generatePatch(claimsResult.value);
      expect(patchResult.ok).toBe(true);
      if (!patchResult.ok) return;

      expect(patchResult.value.state).toBe("staged");
      expect(patchResult.value.op).toBe("create");
      expect(patchResult.value.schemaVersion).toBe(1);
    });

    it("patch claimIds matches the provided claims", async () => {
      const revision = makeRevision("Claim one here. Claim two here.");
      const evdResult = await compiler.extractEvidence(revision);
      if (!evdResult.ok) return;

      const claimsResult = await compiler.extractClaims(evdResult.value);
      if (!claimsResult.ok) return;

      const patchResult = await compiler.generatePatch(claimsResult.value);
      expect(patchResult.ok).toBe(true);
      if (!patchResult.ok) return;

      const claimIds = claimsResult.value.map((c) => c.id);
      expect(patchResult.value.claimIds).toEqual(claimIds);
    });
  });

  describe("round-trip", () => {
    it("acquire text → extract evidence → extract claims → generate patch all succeed", async () => {
      const text = Array.from({ length: 50 }, (_, i) => `Sentence ${i}. `).join(
        "",
      );
      const revision = makeRevision(text);

      const evdResult = await compiler.extractEvidence(revision);
      expect(evdResult.ok).toBe(true);
      if (!evdResult.ok) return;

      const claimsResult = await compiler.extractClaims(evdResult.value);
      expect(claimsResult.ok).toBe(true);
      if (!claimsResult.ok) return;

      const patchResult = await compiler.generatePatch(claimsResult.value);
      expect(patchResult.ok).toBe(true);
      if (!patchResult.ok) return;

      expect(patchResult.value.proposedContent).toContain("Claims");
    });
  });
});

describe("the compiled page carries the source", () => {
  const SOURCE =
    "Alexandria keeps knowledge in Git. " +
    "The vault lock uses a cross-process file lock plus an in-process mutex. " +
    "Retrieval combines BM25 with an optional vector index using reciprocal rank fusion. " +
    "Patches are reviewed before they become commits.";

  it("puts the ingested text in the page, not just its first sentence", async () => {
    const compiler = new OfflineCompiler();
    const evidence = unwrap(
      await compiler.extractEvidence(makeRevision(SOURCE)),
    );
    const claims = unwrap(await compiler.extractClaims(evidence));

    const patch = unwrap(
      await compiler.generatePatch(claims, undefined, {
        title: "notes",
        sourceText: SOURCE,
      }),
    );

    // Without this, everything after each chunk's first sentence was dropped:
    // the document committed fine and then could not be found by search.
    expect(patch.proposedContent).toContain("reciprocal rank fusion");
    expect(patch.proposedContent).toContain("cross-process file lock");
    expect(patch.proposedContent).toContain("reviewed before they become");
  });

  it("still lists the extracted claims", async () => {
    const compiler = new OfflineCompiler();
    const evidence = unwrap(
      await compiler.extractEvidence(makeRevision(SOURCE)),
    );
    const claims = unwrap(await compiler.extractClaims(evidence));
    const patch = unwrap(
      await compiler.generatePatch(claims, undefined, {
        title: "notes",
        sourceText: SOURCE,
      }),
    );
    expect(patch.proposedContent).toContain("## Claims");
    expect(patch.claimIds).toEqual(claims.map((c) => c.id));
  });

  it("falls back to a claims-only page when no source text is supplied", async () => {
    const compiler = new OfflineCompiler();
    const evidence = unwrap(
      await compiler.extractEvidence(makeRevision(SOURCE)),
    );
    const claims = unwrap(await compiler.extractClaims(evidence));
    const patch = unwrap(await compiler.generatePatch(claims));
    expect(patch.proposedContent).toContain("## Claims");
  });
});

describe("recompiling an existing page", () => {
  const existing = {
    id: "pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
    schemaVersion: 1 as const,
    kind: "synthesis" as const,
    status: "published" as const,
    title: "spec",
    tags: ["spec", "reviewed"],
    sourceIds: ["src_01JAAAAAAAAAAAAAAAAAAAAAAA"],
    claimIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    vaultPath: "pages/spec.md",
    extraFrontmatter: { author: "jane", aliases: ["the spec"] },
    body: "The old body.",
    wordCount: 3,
  };

  it("keeps frontmatter Alexandria does not own", async () => {
    const compiler = new OfflineCompiler();
    const evidence = unwrap(
      await compiler.extractEvidence(
        makeRevision("A new version of the spec."),
      ),
    );
    const claims = unwrap(await compiler.extractClaims(evidence));

    const patch = unwrap(
      await compiler.generatePatch(claims, existing, {
        sourceText: "A new version of the spec.",
      }),
    );

    // The body is derived and ours to rewrite; `author:` is the user's.
    // Dropping it here would defeat the whole extraFrontmatter carrier.
    expect(patch.proposedContent).toContain("author: jane");
    expect(patch.proposedContent).toContain("- the spec");
    expect(patch.proposedContent).toContain("A new version of the spec.");
    expect(patch.op).toBe("update");
    expect(patch.targetPath).toBe("pages/spec.md");
  });

  it("keeps the page's identity, tags, kind and status", async () => {
    const compiler = new OfflineCompiler();
    const evidence = unwrap(
      await compiler.extractEvidence(makeRevision("New text.")),
    );
    const claims = unwrap(await compiler.extractClaims(evidence));
    const patch = unwrap(await compiler.generatePatch(claims, existing, {}));

    expect(patch.proposedContent).toContain(existing.id);
    expect(patch.proposedContent).toContain("- reviewed");
    expect(patch.proposedContent).toContain("kind: synthesis");
    expect(patch.proposedContent).toContain("status: published");
    expect(patch.proposedContent).toContain("createdAt: 2026-01-01");
  });
});

describe("a very large source", () => {
  // Compiling 2MB takes between one and three and a half seconds here
  // depending on what else the machine is doing, which leaves no headroom
  // under vitest's 5s default: it timed out at 5993ms during a run that was
  // sharing the box, then passed three times over in isolation.
  it(
    "bounds the page and says it was truncated",
    { timeout: 30_000 },
    async () => {
      // A source may be up to DEFAULT_MAX_SOURCE_BYTES (2MB). Embedding all of
      // it would commit a 2MB Markdown file, index it whole into FTS5, and leave
      // the librarian flagging it `too-long` forever.
      const compiler = new OfflineCompiler();
      const compile = async (chars: number) => {
        const text = "word ".repeat(chars / 5);
        const evidence = unwrap(
          await compiler.extractEvidence(makeRevision(text)),
        );
        const claims = unwrap(await compiler.extractClaims(evidence));
        return unwrap(
          await compiler.generatePatch(claims, undefined, {
            title: "huge",
            sourceText: text,
          }),
        );
      };

      const oneMb = await compile(1_000_000);
      const fourMb = await compile(4_000_000);

      expect(oneMb.proposedContent).toContain("Source truncated at");
      expect(oneMb.proposedContent).toContain("the full text is kept with");

      // The point is that page size stops tracking source size: quadrupling the
      // input must not grow the page. Both the embedded source and the claim
      // list are capped.
      expect(fourMb.proposedContent.length).toBeLessThan(
        oneMb.proposedContent.length * 1.05,
      );
      expect(oneMb.proposedContent.length).toBeLessThan(60_000);
      expect(oneMb.claimIds.length).toBeLessThanOrEqual(50);
      expect(fourMb.claimIds.length).toBeLessThanOrEqual(50);
    },
  );

  it("leaves a source under the limit untouched", async () => {
    const text = "A short document about retrieval.";
    const compiler = new OfflineCompiler();
    const evidence = unwrap(await compiler.extractEvidence(makeRevision(text)));
    const claims = unwrap(await compiler.extractClaims(evidence));
    const patch = unwrap(
      await compiler.generatePatch(claims, undefined, { sourceText: text }),
    );
    expect(patch.proposedContent).toContain(text);
    expect(patch.proposedContent).not.toContain("Source truncated");
  });
});
