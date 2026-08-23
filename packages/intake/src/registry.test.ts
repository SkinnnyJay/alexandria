import { describe, expect, it } from "vitest";
import { newSourceId, newSourceRevisionId } from "@alexandria/domain";
import { ok } from "@alexandria/errors";
import type { Source, SourceRevision } from "@alexandria/contracts";
import type { SourceAdapter } from "./types.js";
import { AdapterRegistry } from "./registry.js";

function revision(
  sourceId: SourceRevision["sourceId"],
  rawText: string,
): SourceRevision {
  return {
    id: newSourceRevisionId(),
    schemaVersion: 1,
    sourceId,
    rawText,
    contentHash: rawText === "same" ? "a".repeat(64) : "b".repeat(64),
    byteSize: rawText.length,
    fetchedAt: new Date().toISOString(),
    metadata: {},
  };
}

function adapterFor(rawText: string): SourceAdapter {
  return {
    kind: "file",
    canHandle: () => true,
    acquire: async () => ok(revision(newSourceId(), rawText)),
  };
}

describe("AdapterRegistry", () => {
  it("reuses a URI's source identity while creating a new revision for changed content", async () => {
    const existing: Source = {
      id: newSourceId(),
      schemaVersion: 1,
      kind: "file",
      uri: "notes.txt",
      trust: "standard",
      tags: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const registry = new AdapterRegistry({
      findSourceByUri: async () => ok(existing),
      findByContentHash: async () => ok(undefined),
    });
    registry.registerAdapter(adapterFor("changed"));

    const result = await registry.acquire({
      kind: "file",
      uri: "notes.txt",
      trust: "standard",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.id).toBe(existing.id);
    expect(result.value.revision.sourceId).toBe(existing.id);
    expect(result.value.revision.id).not.toBe(existing.id);
  });

  it("keeps a distinct source identity when another URI has identical content", async () => {
    const existingRevision = revision(newSourceId(), "same");
    const registry = new AdapterRegistry({
      findSourceByUri: async () => ok(undefined),
      findByContentHash: async () => ok(existingRevision),
    });
    registry.registerAdapter(adapterFor("same"));

    const result = await registry.acquire({
      kind: "file",
      uri: "copy.txt",
      trust: "standard",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.source.id).not.toBe(existingRevision.sourceId);
    expect(result.value.revision.sourceId).toBe(result.value.source.id);
    expect(result.value.revision.id).not.toBe(existingRevision.id);
  });
});
