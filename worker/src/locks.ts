const tails = new Map<string, Promise<unknown>>();

/**
 * Runs `fn` once every earlier call with the same key has finished. Jobs run side by side, and some
 * steps must not (picking a posting slot, refreshing a login). Works within this one process only.
 */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const before = tails.get(key) ?? Promise.resolve();
  const mine = before.then(fn, fn);
  const tail = mine.catch(() => {});
  tails.set(key, tail);
  try {
    return await mine;
  } finally {
    if (tails.get(key) === tail) tails.delete(key);
  }
}
