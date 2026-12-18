import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultConfig } from "@alexandria/config";
import type { SpendLedger } from "@alexandria/adapter-llm";

const createEmbeddingPort = vi.hoisted(() => vi.fn());
const warn = vi.hoisted(() => vi.fn());

vi.mock("@alexandria/adapter-llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@alexandria/adapter-llm")>()),
  createEmbeddingPort,
}));
vi.mock("./logger.js", () => ({ logger: { warn, info: vi.fn() } }));
vi.mock("@alexandria/adapter-sqlite", () => ({ Fts5SearchIndex: class {} }));

const { createSearchIndex } = await import("./search-index.js");

const embedder = {
  dimensions: 4,
  model: "m",
  algorithm: "hash",
  embed: vi.fn(),
};

function config(
  policyLevel: "offline" | "research",
  extra: { budgetUsd?: number; cost?: number } = {},
) {
  const base = createDefaultConfig("/tmp/vault");
  return {
    ...base,
    policyLevel,
    llm: { ...base.llm, budgetUsd: extra.budgetUsd ?? 0 },
    search: {
      ...base.search,
      enableVector: true,
      embeddingProvider: "openai" as const,
      ...(extra.cost !== undefined
        ? { embeddingCostPerMillionTokens: extra.cost }
        : {}),
    },
  };
}

describe("createSearchIndex embeddings", () => {
  beforeEach(() => {
    createEmbeddingPort.mockReset().mockReturnValue(embedder);
    warn.mockReset();
  });

  it("falls back to hash embeddings when policyLevel is offline", () => {
    createSearchIndex(config("offline"), {} as never, {} as SpendLedger);

    expect(createEmbeddingPort).toHaveBeenCalledWith(
      expect.objectContaining({ embeddingProvider: "hash" }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps openai when the policy allows the network", () => {
    createSearchIndex(config("research"), {} as never, {} as SpendLedger);

    expect(createEmbeddingPort).toHaveBeenCalledWith(
      expect.objectContaining({ embeddingProvider: "openai" }),
    );
  });

  it("warns when a budget is set but embeddings are not priced", () => {
    createSearchIndex(
      config("research", { budgetUsd: 5 }),
      {} as never,
      {} as SpendLedger,
    );
    expect(warn).toHaveBeenCalledTimes(1);

    warn.mockReset();
    createSearchIndex(
      config("research", { budgetUsd: 5, cost: 0.02 }),
      {} as never,
      {} as SpendLedger,
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
