/**
 * A tiny "remember it for a little while" store, for summaries that are expensive to work out and fine to be up to a minute old
 * (history-style totals on the analytics and dashboard pages). Each school (key) keeps its own entry, so one school never sees
 * another's numbers. Not used for anything live (who is sitting an exam right now, pending grading, …).
 */
export interface TtlCache<T> {
  get: (key: string) => T | undefined;
  set: (key: string, value: T) => void;
  clear: () => void;
}

export function createTtlCache<T>(ttlMs: number, now: () => number = Date.now, maxEntries = 200): TtlCache<T> {
  const entries = new Map<string, { at: number; value: T }>();
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now() - hit.at >= ttlMs) { entries.delete(key); return undefined; }
      return hit.value;
    },
    set(key, value) {
      if (entries.size >= maxEntries && !entries.has(key)) entries.delete(entries.keys().next().value as string); // oldest out
      entries.set(key, { at: now(), value });
    },
    clear() { entries.clear(); },
  };
}
