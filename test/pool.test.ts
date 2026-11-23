import { describe, expect, it } from "vitest";
import { mapLimit } from "../server/pool.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("mapLimit", () => {
  it("returns the results in the items' order, however long each one takes", async () => {
    const out = await mapLimit([30, 5, 20, 1], 3, async (ms, i) => { await wait(ms); return `${i}:${ms}`; });
    expect(out).toEqual(["0:30", "1:5", "2:20", "3:1"]);
  });

  it("never runs more than `limit` at once, and does run that many together", async () => {
    let running = 0, peak = 0;
    await mapLimit(Array.from({ length: 12 }, (_, i) => i), 4, async () => {
      running++; peak = Math.max(peak, running);
      await wait(10);
      running--;
    });
    expect(peak).toBe(4);
  });

  it("is much faster than one after another", async () => {
    const t0 = Date.now();
    await mapLimit(Array.from({ length: 10 }, () => 0), 5, () => wait(40));
    expect(Date.now() - t0).toBeLessThan(250); // one by one would be 400 ms
  });

  it("handles no items, and a limit larger than the list", async () => {
    expect(await mapLimit([], 5, async () => 1)).toEqual([]);
    expect(await mapLimit([1, 2], 50, async (n) => n * 2)).toEqual([2, 4]);
  });

  it("passes a failure on to the caller", async () => {
    await expect(mapLimit([1, 2, 3], 2, async (n) => { if (n === 2) throw new Error("boom"); return n; })).rejects.toThrow("boom");
  });
});
