import { describe, it, expect } from "vitest";
import { newSourceId, newSourceRevisionId } from "@alexandria/domain";
import type { SourceRevision } from "@alexandria/contracts";
import { OfflineCompiler } from "./offline-compiler.js";

function makeRevision(rawText: string): SourceRevision {
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId: newSourceId(),
    rawText,
    contentHash: "a".repeat(64),
    byteSize: Buffer.byteLength(rawText, "utf8"),
    fetchedAt: new Date().toISOString(),
    metadata: {},
  };
}

const LONG_TEXT = Array.from(
  { length: 1100 },
  (_, i) => `word${i}`,
).join(" ");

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
      const text = Array.from({ length: 50 }, (_, i) => `Sentence ${i}. `).join("");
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
