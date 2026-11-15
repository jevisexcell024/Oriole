import { describe, it, expect } from "vitest";
import { parseBandEdges, bandRanges } from "../src/lib/scoreBands.ts";

describe("parseBandEdges", () => {
  it("accepts ascending numbers between 1 and 99", () => {
    expect(parseBandEdges("20, 40, 60, 80")).toEqual([20, 40, 60, 80]);
    expect(parseBandEdges("50")).toEqual([50]);
  });
  it("rejects empty, descending, out-of-range and non-numbers", () => {
    for (const bad of ["", "abc", "40, 20", "20, 20", "0, 50", "50, 100", "20, 40,"]) expect(parseBandEdges(bad)).toBeNull();
  });
});

describe("bandRanges", () => {
  it("turns break points into score ranges, lowest first", () => {
    expect(bandRanges([20, 40, 60, 80])).toEqual([{ lo: 0, hi: 19 }, { lo: 20, hi: 39 }, { lo: 40, hi: 59 }, { lo: 60, hi: 79 }, { lo: 80, hi: 100 }]);
    expect(bandRanges([50, 70, 90])).toEqual([{ lo: 0, hi: 49 }, { lo: 50, hi: 69 }, { lo: 70, hi: 89 }, { lo: 90, hi: 100 }]);
  });
});
