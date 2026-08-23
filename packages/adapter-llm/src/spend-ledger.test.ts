/**
 * The shared spend cap.
 */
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
    // NaN would make `spent >= cap` false forever; Infinity, true forever.
    ledger.charge(Number.NaN);
    ledger.charge(Number.POSITIVE_INFINITY);
    ledger.charge(-5);
    expect(ledger.spent).toBe(0);
    expect(ledger.exhausted()).toBe(false);
  });

  it("is shared: two spenders draw down the same cap", () => {
    const ledger = new SpendLedger(1);
    // e.g. completions through BudgetGuard, embeddings through meterEmbedding
    ledger.charge(0.6);
    ledger.charge(0.5);
    expect(ledger.exhausted()).toBe(true);
  });
});
