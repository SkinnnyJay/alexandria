/**
 * MCP handler behavioral tests against a temp vault.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContainer } from "@alexandria/runtime";
import { initVault, approveAndCommit } from "@alexandria/application";
import { createDefaultConfig } from "@alexandria/config";
import { SourceDescriptor, PatchId } from "@alexandria/contracts";
import { handleMcpTool } from "./handlers.js";
import {
  IntakeInput,
  SearchInput,
  AnswerInput,
  ApprovePatchInput,
} from "./schemas.js";
import type { AlexandriaContainer } from "@alexandria/runtime";

describe("MCP schemas align with contracts", () => {
  it("IntakeInput trust + uri map to SourceDescriptor", () => {
    const input = IntakeInput.parse({
      uri: "/tmp/notes.txt",
      trust: "standard",
    });
    const d = SourceDescriptor.parse({
      kind: "file",
      uri: input.uri,
      trust: input.trust,
    });
    expect(d.uri).toBe("/tmp/notes.txt");
    expect(d.trust).toBe("standard");
  });

  it("ApprovePatchInput.patchId must satisfy PatchId when valid", () => {
    const bad = ApprovePatchInput.parse({ patchId: "not-a-patch" });
    expect(PatchId.safeParse(bad.patchId).success).toBe(false);
  });

  it("SearchInput requires non-empty query", () => {
    expect(() => SearchInput.parse({ query: "" })).toThrow();
    expect(SearchInput.parse({ query: "knowledge" }).query).toBe("knowledge");
    expect(() =>
      SearchInput.parse({ query: "knowledge", topK: 101 }),
    ).toThrow();
    expect(() =>
      SearchInput.parse({
        query: "knowledge",
        tags: Array.from({ length: 17 }, () => "tag"),
      }),
    ).toThrow();
  });

  it("AnswerInput requires question", () => {
    expect(() => AnswerInput.parse({})).toThrow();
  });
});

describe("MCP handlers (behavioral)", () => {
  let vaultDir: string;
  let container: AlexandriaContainer;
  let sourceFile: string;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-mcp-"));
    sourceFile = join(vaultDir, "notes.txt");
    await writeFile(
      sourceFile,
      "Alexandria stores knowledge in Git. SQLite is the read model.\n",
    );
    const config = {
      ...createDefaultConfig(vaultDir),
      logLevel: "warn" as const,
    };
    container = await createContainer(config);
    const init = await initVault(vaultDir, { writer: container.writer });
    expect(init.ok).toBe(true);
  });

  afterAll(async () => {
    await container.close();
    await rm(vaultDir, { recursive: true, force: true });
  });

  it("intake stages a patch from a file", async () => {
    const r = await handleMcpTool(container, "alexandria/intake", {
      uri: sourceFile,
      trust: "trusted",
      title: "Notes",
    });
    expect(r.isError).toBeFalsy();
    const firstContent = r.content[0];
    expect(firstContent).toBeDefined();
    if (firstContent === undefined) return;
    const body = JSON.parse(firstContent.text) as {
      patchId: string;
      state: string;
    };
    expect(body.patchId).toMatch(/^kp_/);
    expect(body.state).toBeTruthy();

    // Approve + commit so search has content
    const id = PatchId.parse(body.patchId);
    const ac = await approveAndCommit(id, "human", "test", {
      patches: container.patches,
      writer: container.writer,
      vault: container.vault,
      search: container.search,
      decisions: container.decisions,
    });
    expect(ac.ok).toBe(true);
    if (ac.ok) expect(ac.value.commit.status).toBe("committed");
  });

  it("search finds committed content", async () => {
    const r = await handleMcpTool(container, "alexandria/search", {
      query: "Git knowledge",
      topK: 5,
    });
    expect(r.isError).toBeFalsy();
    const firstContent = r.content[0];
    expect(firstContent).toBeDefined();
    expect(firstContent?.text.toLowerCase()).toMatch(/git|knowledge|hit/i);
  });

  it("answer returns extractive mode with citations", async () => {
    const r = await handleMcpTool(container, "alexandria/answer", {
      question: "Where is knowledge stored?",
    });
    expect(r.isError).toBeFalsy();
    const firstContent = r.content[0];
    expect(firstContent).toBeDefined();
    if (firstContent === undefined) return;
    const body = JSON.parse(firstContent.text) as {
      answer: string;
      mode: string;
      citations: string[];
    };
    expect(body.mode).toBe("extractive");
    expect(body.answer.length).toBeGreaterThan(0);
    expect(Array.isArray(body.citations)).toBe(true);
  });

  it("rejects unknown tools", async () => {
    const r = await handleMcpTool(container, "alexandria/nope", {});
    expect(r.isError).toBe(true);
  });
});
