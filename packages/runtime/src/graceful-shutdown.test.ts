import { describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { registerGracefulShutdown } from "./graceful-shutdown.js";

describe("registerGracefulShutdown", () => {
  it("runs cleanup once for either termination signal", async () => {
    const target = new EventEmitter();
    const shutdown = vi.fn(async () => undefined);
    registerGracefulShutdown(shutdown, { target });

    target.emit("SIGINT", "SIGINT");
    target.emit("SIGTERM", "SIGTERM");
    await vi.waitFor(() => expect(shutdown).toHaveBeenCalledTimes(1));
    expect(shutdown).toHaveBeenCalledWith("SIGINT");
  });

  it("removes handlers when disposed", async () => {
    const target = new EventEmitter();
    const shutdown = vi.fn(async () => undefined);
    const dispose = registerGracefulShutdown(shutdown, { target });
    dispose();

    target.emit("SIGTERM", "SIGTERM");
    await Promise.resolve();
    expect(shutdown).not.toHaveBeenCalled();
  });

  it("reports cleanup failures without creating an unhandled rejection", async () => {
    const target = new EventEmitter();
    const failure = new Error("close failed");
    const onError = vi.fn();
    registerGracefulShutdown(async () => Promise.reject(failure), {
      target,
      onError,
    });

    target.emit("SIGTERM", "SIGTERM");
    await vi.waitFor(() =>
      expect(onError).toHaveBeenCalledWith(failure, "SIGTERM"),
    );
  });
});
