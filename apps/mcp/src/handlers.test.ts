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

describe("MCP review tools", () => {
  let vaultDir: string;
  let container: AlexandriaContainer;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-mcp-review-"));
    container = await createContainer({
      ...createDefaultConfig(vaultDir),
      logLevel: "warn" as const,
    });
    const init = await initVault(vaultDir, { writer: container.writer });
    expect(init.ok).toBe(true);
  });

  afterAll(async () => {
    await container.close();
    await rm(vaultDir, { recursive: true, force: true });
  });

  async function call(
    name: string,
    args: unknown,
    approvalMode?: "auto-approve-librarian",
  ) {
    const target =
      approvalMode === undefined
        ? container
        : { ...container, config: { ...container.config, approvalMode } };
    const result = await handleMcpTool(target, name, args);
    return { isError: result.isError === true, text: result.content[0]?.text };
  }

  async function stage(file: string, body: string): Promise<string> {
    const uri = join(vaultDir, file);
    await writeFile(uri, body);
    const staged = await call("alexandria/intake", { uri });
    expect(staged.isError).toBe(false);
    return (JSON.parse(staged.text ?? "") as { patchId: string }).patchId;
  }

  it("lists, shows, approves and audits a staged patch", async () => {
    const patchId = await stage("a.txt", "Git is the source of truth.\n");

    const listed = await call("alexandria/review-status", {});
    expect(JSON.parse(listed.text ?? "")).toMatchObject({
      state: "staged",
      count: 1,
      patches: [{ id: patchId }],
    });

    const shown = await call("alexandria/patch:show", {
      patchId,
      includeContent: true,
    });
    expect(JSON.parse(shown.text ?? "")).toMatchObject({ id: patchId });
    expect(shown.text).toContain("proposedContent");

    const refused = await call("alexandria/patch:approve", { patchId });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("POLICY_CAPABILITY_DENIED");
    expect(refused.text).toContain("outside MCP");
    // Do not hand a shell-capable agent the way around the human gate.
    expect(refused.text).not.toContain("alex patch:approve");
    expect(refused.text).not.toContain("/approve");

    const approved = await call(
      "alexandria/patch:approve",
      { patchId },
      "auto-approve-librarian",
    );
    expect(JSON.parse(approved.text ?? "")).toMatchObject({
      approved: true,
      committed: true,
      patchId,
    });

    const audit = await call("alexandria/audit", { patchId });
    expect(JSON.parse(audit.text ?? "")).toMatchObject({
      patchId,
      decisions: [{ actor: "agent", outcome: "approved" }],
    });
  });

  it("rejects a staged patch", async () => {
    const patchId = await stage("b.txt", "SQLite is the read model.\n");
    const rejected = await call("alexandria/patch:reject", { patchId });
    expect(JSON.parse(rejected.text ?? "")).toMatchObject({ rejected: true });
    const audit = await call("alexandria/audit", { patchId });
    expect(JSON.parse(audit.text ?? "")).toMatchObject({
      decisions: [{ actor: "agent", outcome: "rejected" }],
    });
  });

  it("runs a librarian dry run", async () => {
    const run = await call("alexandria/librarian", { dryRun: true });
    expect(run.isError).toBe(false);
    expect(JSON.parse(run.text ?? "")).toMatchObject({
      dryRun: true,
      patchesSaved: 0,
    });
  });

  it("refuses bad patch ids, unknown tools and ambiguous audits", async () => {
    for (const name of [
      "alexandria/patch:show",
      "alexandria/patch:approve",
      "alexandria/patch:reject",
      "alexandria/audit",
    ]) {
      const refused = await call(name, { patchId: "nope" });
      expect(refused).toEqual({
        isError: true,
        text: "Invalid patch ID: nope",
      });
    }
    expect((await call("alexandria/nope", {})).isError).toBe(true);
    expect((await call("alexandria/audit", {})).text).toContain(
      "Provide exactly one of sessionId or patchId",
    );
    const missing = await call("alexandria/audit", { sessionId: "missing" });
    expect(missing.isError).toBe(true);
  });

  it("refuses research under the default local policy", async () => {
    const run = await call("alexandria/research", {
      image: "alpine:3.20",
      name: "probe",
    });
    expect(run.isError).toBe(true);
  });
});
