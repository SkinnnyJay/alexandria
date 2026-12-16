const WINDOW_MS = 60_000;

/** Sliding one-minute window; returns false once the window is full. */
export function createRateLimiter(maxPerMinute: number): () => boolean {
  const hits: number[] = [];
  return () => {
    const now = Date.now();
    while (hits.length > 0) {
      const oldest = hits[0];
      if (oldest === undefined || now - oldest <= WINDOW_MS) break;
      hits.shift();
    }
    if (hits.length >= maxPerMinute) return false;
    hits.push(now);
    return true;
  };
}
