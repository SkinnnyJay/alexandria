/**
 * LlmCompiler tests: verifies claim extraction and patch generation using a mock invoke function.
 * Tests the offline fallback paths too.
 */
import { describe, it, expect, vi } from "vitest";
import { LlmCompiler } from "./llm-compiler.js";
import { newEvidenceId, newSourceId, newSourceRevisionId } from "@alexandria/domain";
import type { Evidence, SourceRevision } from "@alexandria/contracts";
import { ok, err, appError, unwrap } from "@alexandria/errors";

const now = new Date().toISOString();

function makeEvidence(excerpt: string): Evidence {
  return {
    id: newEvidenceId(),
    schemaVersion: 1,
    sourceId: newSourceId(),
    revisionId: newSourceRevisionId(),
    excerpt,
    offsetStart: 0,
    offsetEnd: excerpt.length,
    extractedAt: now,
  };
}

function makeRevision(rawText: string): SourceRevision {
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId: newSourceId(),
    rawText,
    contentHash: "a".repeat(64),
    byteSize: rawText.length,
    fetchedAt: now,
    metadata: {},
  };
}

describe("LlmCompiler", () => {
  describe("extractEvidence", () => {
    it("delegates to OfflineCompiler (chunking)", async () => {
      const invoke = vi.fn();
      const compiler = new LlmCompiler(invoke as never, "test-model");
      const revision = makeRevision("Alexandria is a knowledge platform. It uses Git.");

      const result = await compiler.extractEvidence(revision);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.length).toBeGreaterThanOrEqual(1);
      expect(invoke).not.toHaveBeenCalled(); // no LLM call for evidence
    });
  });

  describe("extractClaims", () => {
    it("parses valid JSON array from LLM response", async () => {
      const claims = [
        { statement: "Alexandria uses Git-backed Markdown.", confidence: 0.95, status: "supported" },
        { statement: "It supports hybrid retrieval.", confidence: 0.9, status: "supported" },
      ];

      const invoke = vi.fn(async () => ok({ content: `\`\`\`json\n${JSON.stringify(claims)}\n\`\`\`` }));
      const compiler = new LlmCompiler(invoke as never, "test-model");

      const evidence = [
        makeEvidence("Alexandria uses Git-backed Markdown for knowledge storage."),
        makeEvidence("It supports hybrid retrieval combining BM25 and vector search."),
      ];

      const result = await compiler.extractClaims(evidence);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toHaveLength(2);
      expect(result.value[0]?.statement).toBe("Alexandria uses Git-backed Markdown.");
      expect(result.value[0]?.confidence).toBe(0.95);
    });

    it("falls back to offline extraction when LLM returns invalid JSON", async () => {
      const invoke = vi.fn(async () => ok({ content: "Here are the claims: ... malformed" }));
      const compiler = new LlmCompiler(invoke as never, "test-model");
      const evidence = [makeEvidence("Alexandria is a knowledge platform built on Git.")];

      const result = await compiler.extractClaims(evidence);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.length).toBeGreaterThanOrEqual(1);
    });

    it("falls back to offline extraction when LLM call fails", async () => {
      const invoke = vi.fn(async () => err(appError("LLM_GENERATION_FAILED", "timeout")));
      const compiler = new LlmCompiler(invoke as never, "test-model");
      const evidence = [makeEvidence("Git is used as the source of truth.")];

      const result = await compiler.extractClaims(evidence);
      // Falls back — should still return claims via offline path
      expect(result.ok).toBe(true);
    });

    it("returns empty array for empty evidence input", async () => {
      const invoke = vi.fn();
      const compiler = new LlmCompiler(invoke as never, "test-model");
      const result = await compiler.extractClaims([]);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value).toHaveLength(0);
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  describe("generatePatch", () => {
    it("creates a patch when LLM returns valid frontmatter Markdown", async () => {
      const patchContent = [
        "---",
        "id: pg_01TESTPAGEID",
        "kind: concept",
        "status: draft",
        "title: Test Knowledge Page",
        "tags: [test]",
        "sourceIds: []",
        "claimIds: []",
        `createdAt: ${now}`,
        `updatedAt: ${now}`,
        "vaultPath: pages/test.md",
        "schemaVersion: 1",
        "---",
        "This is the synthesized knowledge page body.",
      ].join("\n");

      const invoke = vi.fn(async () => ok({ content: patchContent }));
      const compiler = new LlmCompiler(invoke as never, "test-model");

      const evidence = [makeEvidence("Test evidence excerpt.")];
      const claims = unwrap(await compiler.extractClaims(evidence));

      const result = await compiler.generatePatch(claims);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.proposedContent).toContain("---");
      expect(result.value.op).toBe("create");
      expect(result.value.state).toBe("staged");
      expect(result.value.claimIds).toHaveLength(claims.length);
    });

    it("falls back to offline patch when LLM doesn't produce frontmatter", async () => {
      const invoke = vi.fn(async () => ok({ content: "Just some text, no frontmatter." }));
      const compiler = new LlmCompiler(invoke as never, "test-model");

      const evidence = [makeEvidence("Knowledge is compiled from evidence.")];
      const claims = unwrap(await compiler.extractClaims(evidence));

      const result = await compiler.generatePatch(claims);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      // Offline fallback produces a patch too
      expect(result.value.id).toMatch(/^kp_/);
    });

    it("errors on empty claims array", async () => {
      const invoke = vi.fn();
      const compiler = new LlmCompiler(invoke as never, "test-model");
      const result = await compiler.generatePatch([]);
      expect(result.ok).toBe(false);
    });
  });
});
