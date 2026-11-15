import { describe, it, expect } from "vitest";
import { DENSE_POINTS, isDense, areaLook, lineLook } from "../src/lib/chartStyle.ts";

describe("chart style switch", () => {
  it("goes dense at the threshold and not before", () => {
    expect(isDense(DENSE_POINTS - 1)).toBe(false);
    expect(isDense(DENSE_POINTS)).toBe(true);
    expect(isDense(30)).toBe(true);
  });

  it("keeps today's look with few points (smooth curve, gradient fill, caller's dots)", () => {
    const dot = { r: 3.5, fill: "#c6ff34" };
    const look = areaLook(7, "#c6ff34", "g1", { dot, activeDot: { r: 5 } });
    expect(look.type).toBe("monotone");
    expect(look.fill).toBe("url(#g1)");
    expect(look.strokeWidth).toBe(2);
    expect(look.dot).toEqual(dot);
    expect(areaLook(7, "#c6ff34", "g1").dot).toBe(false);
  });

  it("uses the thin spiky look with many points (straight segments, flat pale fill, no dots)", () => {
    const look = areaLook(30, "#22d3ee", "g1", { dot: { r: 3.5 } });
    expect(look.type).toBe("linear");
    expect(look.strokeWidth).toBe(1.5);
    expect(look.fill).toBe("#22d3ee");
    expect(look.fillOpacity).toBe(0.12);
    expect(look.dot).toBe(false);
    const line = lineLook(30, "#22d3ee");
    expect(line.type).toBe("linear");
    expect(line.dot).toBe(false);
    expect(lineLook(5, "#22d3ee").type).toBe("monotone");
  });
});
