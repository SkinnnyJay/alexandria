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
  /** Tail of the queue of capped calls; see `runCapped`. */
  private queue: Promise<unknown> = Promise.resolve();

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
   * Run a paid call so that checking the cap and charging it cannot interleave
   * with any other paid call on this ledger.
   *
   * The cost of a call is only known once it returns, so concurrent calls would
   * all pass the `exhausted()` check and overspend. With a cap set, calls run
   * one at a time; without one there is nothing to protect and `fn` runs
   * immediately. Completions and embeddings share this queue.
   */
  runCapped<T>(fn: () => Promise<T>): Promise<T> {
    if (this.capUsd <= 0) return fn();
    const turn = this.queue.then(fn);
    this.queue = turn.catch(() => undefined);
    return turn;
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
