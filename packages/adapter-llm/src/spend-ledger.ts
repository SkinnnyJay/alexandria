/**
 * One USD cap shared by every paid call in a container.
 *
 * Completions and embeddings both charge here. Without a shared ledger, an
 * `index:rebuild` over a large vault could bill far past `llm.budgetUsd`.
 *
 * @packageDocumentation
 */

export class SpendLedger {
  private spentUsd = 0;

  /** `capUsd <= 0` means unlimited — the cap is opt-in. */
  constructor(private readonly capUsd: number) {}

  get spent(): number {
    return this.spentUsd;
  }

  get cap(): number {
    return this.capUsd;
  }

  get remaining(): number {
    return this.capUsd <= 0 ? Infinity : this.capUsd - this.spentUsd;
  }

  /** True when a cap is set and already reached. */
  exhausted(): boolean {
    return this.capUsd > 0 && this.spentUsd >= this.capUsd;
  }

  /**
   * Add `usd` to the running total.
   *
   * Non-finite amounts are ignored: adding NaN would make `exhausted()` false
   * forever, and Infinity would make it true forever — either one silently
   * breaks the cap.
   */
  charge(usd: number): void {
    if (Number.isFinite(usd) && usd > 0) this.spentUsd += usd;
  }
}
