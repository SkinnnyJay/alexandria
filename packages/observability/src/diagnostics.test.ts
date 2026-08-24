import { describe, it, expect } from "vitest";
import {
  beginProbe,
  diagnosticsSettings,
  DEFAULT_SLOW_MS,
} from "./diagnostics.js";

describe("diagnosticsSettings", () => {
  it("is enabled by default", () => {
    const s = diagnosticsSettings({});
    expect(s.enabled).toBe(true);
    expect(s.slowMs).toBe(DEFAULT_SLOW_MS);
    expect(s.explicit).toBe(false);
  });

  it.each(["0", "false", "off", "OFF", " off "])(
    "treats %s as disabled",
    (value) => {
      expect(
        diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS: value }).enabled,
      ).toBe(false);
    },
  );

  it("stays enabled for any other value", () => {
    expect(diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS: "1" }).enabled).toBe(
      true,
    );
  });

  it("marks env-configured settings explicit, so a raised log level cannot hide them", () => {
    // A vault with `logLevel: error` swallowed every report: diagnostics said
    // they were enabled and printed nothing.
    expect(diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS: "1" }).explicit).toBe(
      true,
    );
    expect(
      diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS_SLOW_MS: "10" }).explicit,
    ).toBe(true);
  });

  it("reads a custom threshold", () => {
    expect(
      diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS_SLOW_MS: "250" }).slowMs,
    ).toBe(250);
  });

  it("falls back to the default on an unparseable threshold", () => {
    expect(
      diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS_SLOW_MS: "soon" }).slowMs,
    ).toBe(DEFAULT_SLOW_MS);
  });

  it("rejects a negative threshold rather than reporting everything", () => {
    expect(
      diagnosticsSettings({ ALEXANDRIA_DIAGNOSTICS_SLOW_MS: "-1" }).slowMs,
    ).toBe(DEFAULT_SLOW_MS);
  });
});

describe("beginProbe", () => {
  it("returns null when disabled, so callers cost nothing", () => {
    const probe = beginProbe("noop", {
      settings: { enabled: false, slowMs: 0, explicit: true },
    });
    expect(probe).toBeNull();
  });

  it("stays quiet for an operation under the threshold", async () => {
    const probe = beginProbe("fast", {
      settings: { enabled: true, slowMs: 60_000, explicit: true },
    });
    expect(probe).not.toBeNull();
    await expect(probe?.end()).resolves.toBe(false);
  });

  it("reports an operation over the threshold", async () => {
    const probe = beginProbe("slow", {
      settings: { enabled: true, slowMs: 0, explicit: true },
    });
    await expect(probe?.end({ note: "forced" })).resolves.toBe(true);
  });

  it("reports even when the disk path cannot be read", async () => {
    const probe = beginProbe("slow", {
      settings: { enabled: true, slowMs: 0, explicit: true },
      diskPath: "/definitely/not/a/real/path/xyzzy",
    });
    await expect(probe?.end()).resolves.toBe(true);
  });
});
