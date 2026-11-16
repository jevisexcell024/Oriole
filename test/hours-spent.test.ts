import { describe, it, expect } from "vitest";
import { attemptHours, formatSpent } from "../src/lib/hoursSpent.ts";

describe("formatSpent", () => {
  it("shows minutes under two hours, so a short session is not rounded to 0.1 hours", () => {
    expect(formatSpent(0.1)).toEqual({ value: 6, unit: "min", scale: 60 });
    expect(formatSpent(1.5)).toEqual({ value: 90, unit: "min", scale: 60 });
    expect(formatSpent(0)).toEqual({ value: 0, unit: "min", scale: 60 });
  });
  it("shows hours with one decimal from two hours up", () => {
    expect(formatSpent(2)).toEqual({ value: 2, unit: "Hrs", scale: 1 });
    expect(formatSpent(16.46)).toEqual({ value: 16.5, unit: "Hrs", scale: 1 });
  });
  it("treats bad input as nothing", () => {
    expect(formatSpent(NaN).value).toBe(0);
    expect(formatSpent(-3).value).toBe(0);
  });
});

const T0 = Date.parse("2026-11-10T09:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;

describe("attemptHours", () => {
  it("counts the time between starting and handing in", () => {
    expect(attemptHours({ startedAt: iso(T0), submittedAt: iso(T0 + 45 * MIN), durationMinutes: 60 }, T0 + 99 * 3_600_000)).toBeCloseTo(0.75);
  });
  it("counts up to now while the attempt is still open and inside its time limit", () => {
    expect(attemptHours({ startedAt: iso(T0), submittedAt: null, durationMinutes: 60 }, T0 + 20 * MIN)).toBeCloseTo(1 / 3);
  });
  it("never counts more than the exam's time limit, even if the attempt was left open for days", () => {
    expect(attemptHours({ startedAt: iso(T0), submittedAt: null, durationMinutes: 60 }, T0 + 44 * 3_600_000)).toBe(1);
    expect(attemptHours({ startedAt: iso(T0), submittedAt: iso(T0 + 5 * 3_600_000), durationMinutes: 90 }, T0)).toBeCloseTo(1.5);
  });
  it("is never negative, and is 0 for bad dates", () => {
    expect(attemptHours({ startedAt: iso(T0), submittedAt: null, durationMinutes: 60 }, T0 - 10 * MIN)).toBe(0);
    expect(attemptHours({ startedAt: "not a date", submittedAt: null, durationMinutes: 60 }, T0)).toBe(0);
  });
  it("falls back to no cap when the time limit is missing", () => {
    expect(attemptHours({ startedAt: iso(T0), submittedAt: null, durationMinutes: 0 }, T0 + 2 * 3_600_000)).toBe(2);
  });
});
