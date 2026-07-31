import { describe, it, expect } from "vitest";
import React from "react";
import { render } from "ink-testing-library";
import { App } from "./app.js";

describe("TUI App", () => {
  it("renders with mocked search/answer props", () => {
    const { lastFrame, unmount } = render(
      <App
        search={async () => []}
        answer={async () => ({
          answer: "n/a",
          citations: [],
          mode: "extractive",
        })}
      />,
    );

    const frame = lastFrame() ?? "";
    expect(frame).toContain("Alexandria");
    expect(frame).toContain("Query:");
    unmount();
  });
});
