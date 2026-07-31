import { describe, it, expect } from "vitest";
import { shouldAutoApprove } from "./index.js";

describe("shouldAutoApprove", () => {
  it("always approves with auto-approve-all", () => {
    expect(shouldAutoApprove("compile", "auto-approve-all")).toBe(true);
    expect(shouldAutoApprove("librarian", "auto-approve-all")).toBe(true);
  });

  it("auto-approves librarian phase only", () => {
    expect(shouldAutoApprove("librarian", "auto-approve-librarian")).toBe(true);
    expect(shouldAutoApprove("compile", "auto-approve-librarian")).toBe(false);
  });

  it("never auto-approves in human mode", () => {
    expect(shouldAutoApprove("librarian", "human")).toBe(false);
  });
});
