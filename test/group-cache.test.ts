import { describe, expect, it } from "vitest";
import { groupBy, newestFirst } from "../server/group.ts";
import { createTtlCache } from "../server/ttlCache.ts";

describe("groupBy", () => {
  it("collects each key's items in their original order, in one pass", () => {
    const rows = [{ s: "a", n: 1 }, { s: "b", n: 2 }, { s: "a", n: 3 }, { s: "c", n: 4 }, { s: "b", n: 5 }];
    const g = groupBy(rows, (r) => r.s);
    expect([...g.keys()]).toEqual(["a", "b", "c"]);
    expect(g.get("a")!.map((r) => r.n)).toEqual([1, 3]);
    expect(g.get("b")!.map((r) => r.n)).toEqual([2, 5]);
    expect(g.get("zzz")).toBeUndefined();
  });

  it("skips items with no key and copes with an empty list", () => {
    expect(groupBy([], (x: string) => x).size).toBe(0);
    const g = groupBy([{ k: "x" }, { k: null }, { k: undefined }, { k: "x" }], (r) => r.k);
    expect(g.get("x")).toHaveLength(2);
    expect(g.size).toBe(1);
  });
});

describe("newestFirst", () => {
  it("orders ISO dates newest first, the same as localeCompare did, with missing dates last", () => {
    const dates = ["2026-01-05T10:00:00.000Z", "2026-03-01T00:00:00.000Z", null, "2025-12-31T23:59:59.999Z", "2026-03-01T00:00:00.000Z", undefined];
    const fast = [...dates].sort(newestFirst);
    const slow = [...dates].sort((a, b) => (b ?? "").localeCompare(a ?? ""));
    expect(fast).toEqual(slow);
    expect(fast.slice(0, 2)).toEqual(["2026-03-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"]);
    expect(fast.slice(-2).every((d) => d == null)).toBe(true);
  });
});

describe("createTtlCache", () => {
  it("returns what was stored until the time is up, then forgets it", () => {
    let t = 1000;
    const c = createTtlCache<string>(500, () => t);
    expect(c.get("school-a")).toBeUndefined();
    c.set("school-a", "numbers");
    t = 1499; expect(c.get("school-a")).toBe("numbers");
    t = 1500; expect(c.get("school-a")).toBeUndefined();
  });

  it("keeps each school's entry separate", () => {
    const c = createTtlCache<number>(60_000);
    c.set("a", 1); c.set("b", 2);
    expect(c.get("a")).toBe(1);
    expect(c.get("b")).toBe(2);
    c.clear();
    expect(c.get("a")).toBeUndefined();
  });

  it("never grows past its limit: the oldest entry goes first", () => {
    const c = createTtlCache<number>(60_000, Date.now, 3);
    c.set("1", 1); c.set("2", 2); c.set("3", 3); c.set("4", 4);
    expect(c.get("1")).toBeUndefined();
    expect([c.get("2"), c.get("3"), c.get("4")]).toEqual([2, 3, 4]);
    c.set("3", 33); // overwriting an existing key does not push anything out
    expect([c.get("2"), c.get("3"), c.get("4")]).toEqual([2, 33, 4]);
  });
});
