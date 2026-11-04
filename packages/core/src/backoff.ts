/**
 * Exponential backoff with full jitter.
 * attempt is 1-based (the attempt that just failed).
 */
export function backoffDelayMs(
  attempt: number,
  opts: { baseMs?: number; maxMs?: number; random?: () => number } = {},
): number {
  const base = opts.baseMs ?? 30_000;
  const max = opts.maxMs ?? 30 * 60_000;
  const rnd = opts.random ?? Math.random;
  const exp = Math.min(max, base * 2 ** Math.max(0, attempt - 1));
  // Full jitter, but never less than half the exponential step.
  return Math.round(exp / 2 + rnd() * (exp / 2));
}
