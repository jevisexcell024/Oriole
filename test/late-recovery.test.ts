import { describe, it, expect } from "vitest";
import { parseSavedAt, outageEvidence, OUTAGE_GAP_MS } from "../server/lateRecovery.ts";
import { lateSyncEligible, LATE_SYNC_GRACE_MS } from "../server/grading.ts";
import type { Attempt } from "../shared/types.ts";

const T0 = 1_800_000_000_000; // the deadline
const closed = (over: Partial<Attempt> = {}) => ({ id: "a", status: "submitted", submittedAt: new Date(T0 + 1000).toISOString(), ...over }) as Attempt;

describe("what counts as a 'written at' time for a late answer", () => {
  it("accepts a real time, as a number or as numeric text", () => {
    expect(parseSavedAt(T0 - 5000)).toBe(T0 - 5000);
    expect(parseSavedAt(String(T0 - 5000))).toBe(T0 - 5000);
  });

  it("does not accept a missing, empty, null, zero or negative time (null would otherwise read as 'long ago')", () => {
    for (const bad of [undefined, null, "", "   ", 0, "0", -1, NaN, "abc", {}, [], true]) expect(parseSavedAt(bad), String(bad)).toBeUndefined();
  });

  it("is what lateSyncEligible now relies on: null / 0 / empty no longer pass as 'before the deadline'", () => {
    const now = T0 + 60_000;
    expect(lateSyncEligible(closed(), T0, T0 - 1000, now)).toBe(true);
    for (const bad of [null, 0, "", undefined, "0", -5]) expect(lateSyncEligible(closed(), T0, bad, now), String(bad)).toBe(false);
  });

  it("accepts late answers for days, not minutes — school internet can be down for hours", () => {
    expect(LATE_SYNC_GRACE_MS).toBeGreaterThanOrEqual(48 * 3600_000);
    expect(lateSyncEligible(closed(), T0, T0 - 1000, T0 + 1000 + 24 * 3600_000)).toBe(true);
    expect(lateSyncEligible(closed(), T0, T0 - 1000, T0 + 1000 + LATE_SYNC_GRACE_MS + 1)).toBe(false);
  });
});

describe("was the student really cut off before the deadline?", () => {
  it("yes, when the server stopped hearing from their exam page well before time ran out", () => {
    expect(outageEvidence(T0 - 10 * 60_000, T0)).toBe(true);
    expect(outageEvidence(T0 - OUTAGE_GAP_MS, T0)).toBe(true);
  });

  it("no, when they were in contact right up to the deadline (they have nothing to recover)", () => {
    expect(outageEvidence(T0 - 5_000, T0)).toBe(false);
    expect(outageEvidence(T0 - OUTAGE_GAP_MS + 1, T0)).toBe(false);
    expect(outageEvidence(T0, T0)).toBe(false);
  });

  it("is not held against the student when the server doesn't know (for example it has just restarted)", () => {
    expect(outageEvidence(undefined, T0)).toBe(true);
  });

  it("allows more than the page's own polling gap, so an online student is never mistaken for a cut-off one", () => {
    expect(OUTAGE_GAP_MS).toBeGreaterThan(40_000); // control polls come at least every ~36 s, even on a slow connection
  });
});
