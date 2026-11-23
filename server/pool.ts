/**
 * Runs `work` for every item, `limit` at a time instead of one after another, and returns the results in the items' order.
 * Used where one click means many slow, independent jobs (sending an e-mail to every student): sending them one by one made the
 * click take as long as all of them added together.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const runner = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await work(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, runner));
  return results;
}
