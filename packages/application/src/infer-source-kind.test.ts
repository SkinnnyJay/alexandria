import { describe, it, expect } from "vitest";
import { inferSourceKind } from "./infer-source-kind.js";

describe("inferSourceKind", () => {
  it("classifies http(s) URLs", () => {
    expect(inferSourceKind("https://example.com/a")).toBe("url");
    expect(inferSourceKind("HTTP://Example.COM")).toBe("url");
  });

  it("defaults to file for paths and file://", () => {
    expect(inferSourceKind("/tmp/notes.md")).toBe("file");
    expect(inferSourceKind("file:///tmp/notes.md")).toBe("file");
    expect(inferSourceKind("httpss://typo.example")).toBe("file");
  });
});
