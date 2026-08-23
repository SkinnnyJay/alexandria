import { describe, it, expect } from "vitest";
import { KnowledgePageSchema } from "./page.js";
import { KnowledgePatchSchema } from "./patch.js";
import { WorkflowRunSchema } from "./workflow.js";
import { SessionSchema } from "./session.js";
import { EvalMetric, EvaluationResultSchema } from "./evaluation.js";
import { PluginManifest } from "./plugin.js";
import { RetrievalQuery } from "./retrieval.js";
import {
  newPageId,
  newPatchId,
  newWorkflowRunId,
  newSessionId,
  newEvalResultId,
} from "@alexandria/domain";
import {
  MAX_SEARCH_FILTER_VALUES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TAG_CHARS,
  MAX_SEARCH_TOP_K,
} from "@alexandria/domain";

describe("RetrievalQuery bounds", () => {
  it("rejects oversized query and metadata filters", () => {
    expect(() =>
      RetrievalQuery.parse({ query: "x".repeat(MAX_SEARCH_QUERY_CHARS + 1) }),
    ).toThrow();
    expect(() =>
      RetrievalQuery.parse({ query: "ok", topK: MAX_SEARCH_TOP_K + 1 }),
    ).toThrow();
    expect(() =>
      RetrievalQuery.parse({
        query: "ok",
        tags: Array.from({ length: MAX_SEARCH_FILTER_VALUES + 1 }, () => "tag"),
      }),
    ).toThrow();
    expect(() =>
      RetrievalQuery.parse({
        query: "ok",
        tags: ["x".repeat(MAX_SEARCH_TAG_CHARS + 1)],
      }),
    ).toThrow();
  });
});

function now() {
  return new Date().toISOString();
}

describe("KnowledgePage round-trip", () => {
  it("parses a valid page", () => {
    const raw = {
      id: newPageId(),
      kind: "concept" as const,
      status: "published" as const,
      title: "TypeScript",
      tags: ["typescript", "programming"],
      sourceIds: [],
      claimIds: [],
      createdAt: now(),
      updatedAt: now(),
      vaultPath: "concepts/typescript.md",
      schemaVersion: 1 as const,
      body: "# TypeScript\n\nA typed superset of JavaScript.",
      wordCount: 7,
    };
    const parsed = KnowledgePageSchema.parse(raw);
    expect(parsed.title).toBe("TypeScript");
    expect(parsed.wordCount).toBe(7);
  });

  it("rejects invalid pageKind", () => {
    const raw = {
      id: newPageId(),
      kind: "invalid",
      status: "published",
      title: "X",
      createdAt: now(),
      updatedAt: now(),
      vaultPath: "x.md",
      schemaVersion: 1,
      body: "",
      wordCount: 0,
    };
    expect(() => KnowledgePageSchema.parse(raw)).toThrow();
  });

  it("rejects empty title", () => {
    const raw = {
      id: newPageId(),
      kind: "concept",
      status: "published",
      title: "",
      createdAt: now(),
      updatedAt: now(),
      vaultPath: "x.md",
      schemaVersion: 1,
      body: "",
      wordCount: 0,
    };
    expect(() => KnowledgePageSchema.parse(raw)).toThrow();
  });
});

describe("KnowledgePatch round-trip", () => {
  it("parses a valid patch", () => {
    const raw = {
      id: newPatchId(),
      schemaVersion: 1 as const,
      op: "create" as const,
      state: "staged" as const,
      phase: "compile" as const,
      targetPath: "concepts/new-page.md",
      proposedContent: "---\nid: ...\n---\n# New Page",
      rationale: "New concept discovered",
      createdAt: now(),
      updatedAt: now(),
    };
    const parsed = KnowledgePatchSchema.parse(raw);
    expect(parsed.op).toBe("create");
    expect(parsed.sourceIds).toEqual([]); // default
  });
});

describe("WorkflowRun round-trip", () => {
  it("parses a run with no steps", () => {
    const raw = {
      id: newWorkflowRunId(),
      schemaVersion: 1 as const,
      workflowName: "research",
      status: "succeeded" as const,
      triggerInput: { query: "TypeScript" },
      startedAt: now(),
    };
    const parsed = WorkflowRunSchema.parse(raw);
    expect(parsed.steps).toEqual([]);
    expect(parsed.totalTokensUsed).toBe(0);
  });
});

describe("Session round-trip", () => {
  it("parses a session", () => {
    const raw = {
      id: newSessionId(),
      schemaVersion: 1 as const,
      transport: "cli" as const,
      startedAt: now(),
    };
    const parsed = SessionSchema.parse(raw);
    expect(parsed.totalCostUsd).toBe(0);
  });
});

describe("EvaluationResult round-trip", () => {
  it("parses with passing metrics", () => {
    const raw = {
      id: newEvalResultId(),
      schemaVersion: 1 as const,
      suite: "retrieval" as const,
      label: "Retrieval baseline",
      metrics: [
        {
          name: "precision@8",
          value: 0.72,
          gate: { threshold: 0.6, direction: "at-least", passed: true },
        },
      ],
      passed: true,
      evaluatedAt: now(),
      durationMs: 1234,
    };
    const parsed = EvaluationResultSchema.parse(raw);
    expect(parsed.passed).toBe(true);
  });

  it("rejects empty metrics", () => {
    const raw = {
      id: newEvalResultId(),
      schemaVersion: 1,
      suite: "retrieval",
      label: "x",
      metrics: [],
      passed: true,
      evaluatedAt: now(),
      durationMs: 0,
    };
    expect(() => EvaluationResultSchema.parse(raw)).toThrow();
  });

  it("rejects a partial gate: a threshold with no verdict", () => {
    expect(() =>
      EvalMetric.parse({
        name: "latency_ms",
        value: 120,
        gate: { threshold: 100, direction: "at-most" },
      }),
    ).toThrow();
  });

  it("rejects a partial gate: a verdict with no threshold", () => {
    expect(() =>
      EvalMetric.parse({
        name: "latency_ms",
        value: 120,
        gate: { passed: true },
      }),
    ).toThrow();
  });
});

describe("PluginManifest round-trip", () => {
  it("parses a valid manifest", () => {
    const raw = {
      id: "@alexandria/plugin-web-source",
      version: "1.0.0",
      category: "source-adapter" as const,
      tier: "in-process" as const,
      capabilities: ["network" as const],
      description: "Fetches web pages as knowledge sources",
    };
    const parsed = PluginManifest.parse(raw);
    expect(parsed.capabilities).toContain("network");
  });

  it("rejects invalid scoped ID", () => {
    const raw = {
      id: "not-scoped",
      version: "1.0.0",
      category: "source-adapter",
      tier: "in-process",
      description: "x",
    };
    expect(() => PluginManifest.parse(raw)).toThrow();
  });
});
