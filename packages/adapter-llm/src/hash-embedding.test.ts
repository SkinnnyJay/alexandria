import { describe, it, expect } from "vitest";
import { DEFAULT_HASH_EMBEDDING_DIMENSIONS } from "@alexandria/domain";
import { createHashEmbedding } from "./hash-embedding.js";

describe("HashEmbedding", () => {
  const embedder = createHashEmbedding();

  it("uses default dimensions of 384", () => {
    expect(embedder.dimensions).toBe(DEFAULT_HASH_EMBEDDING_DIMENSIONS);
    expect(DEFAULT_HASH_EMBEDDING_DIMENSIONS).toBe(384);
  });

  it("is deterministic: same text → same vector", async () => {
    const a = await embedder.embed(["The quick brown fox"]);
    const b = await embedder.embed(["The quick brown fox"]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.value.vectors[0]).toEqual(b.value.vectors[0]);
  });

  it("produces different vectors for different texts", async () => {
    const result = await embedder.embed([
      "quantum entanglement and superposition",
      "gardening tips for tomatoes",
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.vectors[0]).not.toEqual(result.value.vectors[1]);
  });

  it("L2-normalizes non-empty embeddings to ~1", async () => {
    const result = await embedder.embed(["alexandria knowledge vault search"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const v = result.value.vectors[0];
    expect(v).toBeDefined();
    if (v === undefined) return;
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it("produces non-zero vectors for CJK text", async () => {
    const result = await embedder.embed(["知識庫検索システム"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const v = result.value.vectors[0];
    expect(v).toBeDefined();
    if (v === undefined) return;
    const sumSq = v.reduce((s, x) => s + x * x, 0);
    expect(sumSq).toBeGreaterThan(0);
  });

  it("respects custom dimensions", async () => {
    const small = createHashEmbedding(16);
    const result = await small.embed(["hello world"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.vectors[0]).toHaveLength(16);
    expect(small.dimensions).toBe(16);
  });
});
