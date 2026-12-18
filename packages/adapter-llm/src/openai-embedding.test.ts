import { describe, expect, it, vi } from "vitest";
import { embedMany } from "ai";
import { createOpenAiEmbedding } from "./openai-embedding.js";

vi.mock("ai", () => ({ embedMany: vi.fn() }));
vi.mock("@ai-sdk/openai", () => ({
  createOpenAI: () => ({ embedding: () => ({}) }),
}));

describe("createOpenAiEmbedding", () => {
  it("aborts a call that never answers", async () => {
    vi.mocked(embedMany).mockImplementation(
      (options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const port = createOpenAiEmbedding({
      model: "m",
      dimensions: 4,
      timeoutMs: 20,
    });

    const result = await port.embed(["hello"]);

    expect(result.ok).toBe(false);
  }, 2000);
});
