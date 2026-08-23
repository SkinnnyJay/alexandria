import { describe, expect, it } from "vitest";
import { createLogger, getRootLogger, initLogger } from "./index.js";

describe("observability logger", () => {
  it("initializes a named root logger and gives children their module binding", () => {
    const root = initLogger({ name: "alex-test", level: "warn" });
    const child = createLogger("intake");

    expect(getRootLogger()).toBe(root);
    expect(root.bindings()).toMatchObject({ name: "alex-test" });
    expect(child.bindings()).toMatchObject({
      name: "alex-test",
      module: "intake",
    });
    expect(root.level).toBe("warn");
  });

  it("reconfigures the existing root so import-time children honor the active level", () => {
    const root = getRootLogger();
    const before = createLogger("before-reconfigure");
    const configured = initLogger({
      level: "error",
      name: "ignored-after-init",
    });

    expect(configured).toBe(root);
    expect(root.level).toBe("error");
    expect(before.level).toBe("error");
  });
});
