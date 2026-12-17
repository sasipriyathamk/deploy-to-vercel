/** Small process-local cache: coalesce concurrent loads, expire successes, never cache failures. */
export function createAsyncCache<K, V>(ttlMs: number, maxEntries: number, now = Date.now) {
  if (!(ttlMs > 0) || !Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new Error("Cache requires a positive TTL and entry limit");
  }
  type Entry = { promise: Promise<V>; expiresAt: number };
  const entries = new Map<K, Entry>();
  return (key: K, load: () => Promise<V>): Promise<V> => {
    const time = now();
    for (const [k, entry] of entries) {
      if (entry.expiresAt <= time) entries.delete(k);
    }
    const hit = entries.get(key);
    if (hit) {
      // LRU order, without extending the freshness window.
      entries.delete(key);
      entries.set(key, hit);
      return hit.promise;
    }
    while (entries.size >= maxEntries) entries.delete(entries.keys().next().value!);
    const entry: Entry = { promise: undefined!, expiresAt: Infinity };
    entry.promise = Promise.resolve().then(load).then((value) => {
      entry.expiresAt = now() + ttlMs;
      return value;
    }, (error: unknown) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.set(key, entry);
    return entry.promise;
  };
}
