/**
 * Splits a list into groups by a key, in ONE pass: `groupBy(attempts, (a) => a.candidateId).get(studentId)` is that student's
 * attempts. Code that looped over students and filtered the whole attempts list for each one (students × attempts steps) uses this
 * instead (students + attempts steps): with a couple of thousand students and thousands of attempts the first form kept the
 * whole server busy for a quarter of a second, during which nothing else (answer saves included) could be served.
 */
export function groupBy<T>(items: readonly T[], keyOf: (item: T) => string | null | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key == null) continue;
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/** Newest-first ordering for ISO date strings (which sort correctly as plain text — much faster than localeCompare on long lists). */
export function newestFirst(a: string | null | undefined, b: string | null | undefined): number {
  const x = a ?? "", y = b ?? "";
  return x < y ? 1 : x > y ? -1 : 0;
}
