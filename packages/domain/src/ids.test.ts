import { describe, it, expect } from "vitest";
import {
  ClaimId,
  DecisionId,
  EvalResultId,
  EvidenceId,
  newClaimId,
  newDecisionId,
  newEvalResultId,
  newEvidenceId,
  SourceId,
  newSourceId,
  newSourceRevisionId,
  PageId,
  newPageId,
  PatchId,
  newPatchId,
  newResearchRunId,
  SessionId,
  newSessionId,
  VaultPath,
  WorkflowRunId,
  newWorkflowRunId,
  ResearchRunId,
  SourceRevisionId,
} from "./index.js";

describe("ID schemas", () => {
  it("generates and validates SourceId", () => {
    const id = newSourceId();
    expect(id).toMatch(/^src_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(() => SourceId.parse(id)).not.toThrow();
  });

  it("generates and validates PageId", () => {
    const id = newPageId();
    expect(id).toMatch(/^pg_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(() => PageId.parse(id)).not.toThrow();
  });

  it("generates and validates PatchId", () => {
    const id = newPatchId();
    expect(id).toMatch(/^kp_[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(() => PatchId.parse(id)).not.toThrow();
  });

  it("rejects wrong prefix", () => {
    expect(() => SourceId.parse("pg_01JAAAAAAAAAAAAAAAAAAAAAAA")).toThrow();
  });

  it("rejects malformed ULID (too short)", () => {
    expect(() => PageId.parse("pg_01J")).toThrow();
  });

  it("rejects empty string", () => {
    expect(() => SessionId.parse("")).toThrow();
  });

  it("generates monotonically increasing IDs", () => {
    const ids = Array.from({ length: 5 }, () => newPageId());
    for (let i = 1; i < ids.length; i++) {
      const current = ids[i];
      const previous = ids[i - 1];
      expect(current).toBeDefined();
      expect(previous).toBeDefined();
      expect((current ?? "") >= (previous ?? "")).toBe(true);
    }
  });

  it.each([
    ["source revision", SourceRevisionId, newSourceRevisionId],
    ["evidence", EvidenceId, newEvidenceId],
    ["claim", ClaimId, newClaimId],
    ["workflow run", WorkflowRunId, newWorkflowRunId],
    ["research run", ResearchRunId, newResearchRunId],
    ["session", SessionId, newSessionId],
    ["decision", DecisionId, newDecisionId],
    ["evaluation", EvalResultId, newEvalResultId],
  ] as const)("generates a valid %s ID", (_name, schema, create) => {
    expect(schema.safeParse(create()).success).toBe(true);
  });
});

describe("VaultPath", () => {
  it("accepts a relative path", () => {
    expect(() => VaultPath.parse("concepts/typescript.md")).not.toThrow();
  });

  it("accepts a simple filename", () => {
    expect(() => VaultPath.parse("README.md")).not.toThrow();
  });

  it("rejects absolute paths", () => {
    expect(() => VaultPath.parse("/etc/passwd")).toThrow();
  });

  it("rejects path traversal", () => {
    expect(() => VaultPath.parse("../../etc/passwd")).toThrow();
  });

  it("rejects backslashes", () => {
    expect(() => VaultPath.parse("concepts\\typescript.md")).toThrow();
  });

  it("rejects empty string", () => {
    expect(() => VaultPath.parse("")).toThrow();
  });

  it.each(["*.md", "notes/[ab].md", "a?.md", ":(top)x.md"])(
    "rejects glob or pathspec syntax: %s",
    (p) => {
      expect(() => VaultPath.parse(p)).toThrow();
    },
  );

  it.each([".git/config", "a/.GIT/hooks/x", ".alexandria/config.yaml"])(
    "rejects repository and tool state: %s",
    (p) => {
      expect(() => VaultPath.parse(p)).toThrow();
    },
  );

  it.each(["-u", "-A", "notes/-x.md", "-notes.md"])(
    "rejects a segment git would read as an option: %s",
    (p) => {
      expect(() => VaultPath.parse(p)).toThrow();
    },
  );

  it("accepts dotfiles that merely start with .git", () => {
    expect(() => VaultPath.parse(".gitignore")).not.toThrow();
  });
});
