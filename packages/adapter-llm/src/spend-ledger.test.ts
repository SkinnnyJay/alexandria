import { describe, it, expect } from "vitest";
import { SpendLedger } from "./spend-ledger.js";

describe("SpendLedger", () => {
  it("is unlimited when no cap is set", () => {
    const ledger = new SpendLedger(0);
    ledger.charge(1_000_000);
    expect(ledger.exhausted()).toBe(false);
    expect(ledger.remaining).toBe(Infinity);
  });

  it("reports exhaustion once the cap is reached", () => {
    const ledger = new SpendLedger(1);
    ledger.charge(0.4);
    expect(ledger.exhausted()).toBe(false);
    ledger.charge(0.7);
    expect(ledger.exhausted()).toBe(true);
    expect(ledger.remaining).toBeCloseTo(-0.1, 6);
  });

  it("ignores non-finite and negative charges", () => {
    const ledger = new SpendLedger(1);
    ledger.charge(Number.NaN);
    ledger.charge(Number.POSITIVE_INFINITY);
    ledger.charge(-5);
    expect(ledger.spent).toBe(0);
    expect(ledger.exhausted()).toBe(false);
  });

  it("is shared: two spenders draw down the same cap", () => {
    const ledger = new SpendLedger(1);
    ledger.charge(0.6);
    ledger.charge(0.5);
    expect(ledger.exhausted()).toBe(true);
  });

  it("runCapped runs capped calls one at a time", async () => {
    const ledger = new SpendLedger(1);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
    };
    await Promise.all(Array.from({ length: 5 }, () => ledger.runCapped(task)));
    expect(peak).toBe(1);
  });

  it("runCapped keeps running after a failed call", async () => {
    const ledger = new SpendLedger(1);
    await expect(
      ledger.runCapped(() => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    await expect(ledger.runCapped(() => Promise.resolve(7))).resolves.toBe(7);
  });

  it("runCapped does not serialise when uncapped", async () => {
    const ledger = new SpendLedger(0);
    let active = 0;
    let peak = 0;
    const task = async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
    };
    await Promise.all(Array.from({ length: 3 }, () => ledger.runCapped(task)));
    expect(peak).toBe(3);
  });
});
