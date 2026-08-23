import { describe, expect, it } from "vitest";
import { parsePositiveInteger } from "./index.js";

describe("parsePositiveInteger", () => {
  it("accepts positive safe integers", () => {
    expect(parsePositiveInteger("12", "--top-k")).toBe(12);
  });

  it.each(["0", "-1", "1.5", "NaN", "Infinity", "12abc"])(
    "rejects %s",
    (value) => {
      expect(() => parsePositiveInteger(value, "--top-k")).toThrow(
        "--top-k must be a positive integer",
      );
    },
  );
});
