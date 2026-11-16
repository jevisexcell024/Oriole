import { describe, it, expect } from "vitest";
import { scheduleStatus, timelineRange, barGeometry, upNext, distanceUnit } from "../src/lib/schedule.ts";

const NOW = new Date(2026, 10, 15, 12, 0, 0).getTime(); // Nov 15, 2026, local noon
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m, d, h).toISOString();

describe("scheduleStatus", () => {
  it("is always open with no dates", () => {
    expect(scheduleStatus(null, null, NOW)).toBe("always");
    expect(scheduleStatus(undefined, undefined, NOW)).toBe("always");
  });
  it("is scheduled when it opens later", () => {
    expect(scheduleStatus(at(2026, 10, 20), at(2026, 10, 21), NOW)).toBe("scheduled");
    expect(scheduleStatus(at(2026, 10, 20), null, NOW)).toBe("scheduled");
  });
  it("is closed once its closing time has passed", () => {
    expect(scheduleStatus(at(2026, 9, 1), at(2026, 9, 2), NOW)).toBe("closed");
    expect(scheduleStatus(null, at(2026, 10, 1), NOW)).toBe("closed");
  });
  it("is open now inside the window, and with only a closing date still ahead", () => {
    expect(scheduleStatus(at(2026, 10, 14), at(2026, 10, 16), NOW)).toBe("open");
    expect(scheduleStatus(null, at(2027, 9, 18), NOW)).toBe("open");
    expect(scheduleStatus(at(2026, 10, 1), null, NOW)).toBe("open");
  });
});

describe("timelineRange", () => {
  it("runs from the 1st of last month to the end of the month two months ahead", () => {
    const r = timelineRange(NOW);
    expect(new Date(r.start)).toEqual(new Date(2026, 9, 1)); // Oct 1
    expect(new Date(r.end)).toEqual(new Date(2027, 1, 1));   // up to Feb 1 = end of January
    expect(r.months.map((m) => new Date(m.at).getMonth())).toEqual([9, 10, 11, 0]);
    expect(r.months[0].frac).toBe(0);
    expect(r.months.every((m, i, a) => i === 0 || m.frac > a[i - 1].frac)).toBe(true);
  });
  it("copes with the year turning over", () => {
    const r = timelineRange(new Date(2026, 0, 10).getTime()); // January
    expect(new Date(r.start)).toEqual(new Date(2025, 11, 1));
    expect(new Date(r.end)).toEqual(new Date(2026, 3, 1));
  });
});

describe("barGeometry", () => {
  const r = timelineRange(NOW);
  const span = r.end - r.start;
  it("places a window inside the range", () => {
    const g = barGeometry(new Date(r.start + span * 0.25).toISOString(), new Date(r.start + span * 0.5).toISOString(), r);
    expect(g.left).toBeCloseTo(0.25, 5);
    expect(g.width).toBeCloseTo(0.25, 5);
    expect(g.pinRight).toBe(false);
  });
  it("starts at the left edge with no opening date and runs to the right edge with no closing date", () => {
    const noOpen = barGeometry(null, new Date(r.start + span * 0.4).toISOString(), r);
    expect(noOpen.left).toBe(0);
    expect(noOpen.width).toBeCloseTo(0.4, 5);
    const noClose = barGeometry(new Date(r.start + span * 0.6).toISOString(), null, r);
    expect(noClose.left).toBeCloseTo(0.6, 5);
    expect(noClose.left + noClose.width).toBeCloseTo(1, 5);
  });
  it("spans the whole range when always open, and clips what runs past the edges", () => {
    expect(barGeometry(null, null, r)).toMatchObject({ left: 0, width: 1 });
    const long = barGeometry(new Date(r.start - span).toISOString(), new Date(r.end + span).toISOString(), r);
    expect(long).toMatchObject({ left: 0, width: 1 });
  });
  it("leaves a sliver at the nearest edge for a window wholly outside the range", () => {
    const before = barGeometry(new Date(r.start - 3 * span).toISOString(), new Date(r.start - 2 * span).toISOString(), r);
    expect(before).toMatchObject({ left: 0, width: 0, pinRight: false });
    const after = barGeometry(new Date(r.end + span).toISOString(), new Date(r.end + 2 * span).toISOString(), r);
    expect(after.pinRight).toBe(true);
  });
});

describe("upNext", () => {
  const exams = [
    { id: "a", title: "Alpha", availableFrom: at(2026, 10, 20), availableUntil: at(2026, 10, 25) },
    { id: "b", title: "Beta", availableFrom: at(2026, 9, 1), availableUntil: at(2026, 10, 18) },
    { id: "c", title: "Gamma", availableFrom: null, availableUntil: null },
    { id: "d", title: "Delta", availableFrom: null, availableUntil: at(2027, 9, 18) },
    { id: "e", title: "Epsilon", availableFrom: at(2026, 10, 30), availableUntil: at(2026, 11, 2) },
  ];
  it("lists upcoming opens and closes, soonest first, and drops the past", () => {
    const next = upNext(exams, NOW);
    expect(next.map((e) => `${e.title}:${e.kind}`)).toEqual(["Beta:closes", "Alpha:opens", "Alpha:closes", "Epsilon:opens"]);
  });
  it("is empty when nothing is ahead", () => {
    expect(upNext([{ id: "x", title: "X", availableFrom: at(2026, 0, 1), availableUntil: at(2026, 0, 2) }], NOW)).toEqual([]);
  });
});

describe("distanceUnit", () => {
  it("speaks in minutes, hours, days, then months", () => {
    expect(distanceUnit(30_000)).toEqual({ value: 1, unit: "minute" });
    expect(distanceUnit(45 * 60_000)).toEqual({ value: 45, unit: "minute" });
    expect(distanceUnit(5 * 3_600_000)).toEqual({ value: 5, unit: "hour" });
    expect(distanceUnit(3 * 86_400_000)).toEqual({ value: 3, unit: "day" });
    expect(distanceUnit(335 * 86_400_000)).toEqual({ value: 11, unit: "month" });
  });
});
