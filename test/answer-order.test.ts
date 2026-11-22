import { describe, it, expect } from "vitest";
import { isStaleAnswer, trustedStamp, CLOCK_SKEW_MS } from "../server/answerOrder.ts";

const NOW = 1_800_000_000_000;

describe("keeping an older answer from overwriting a newer one", () => {
  it("an answer set before the stored one is stale; the same moment or later is not", () => {
    expect(isStaleAnswer(NOW - 1000, NOW - 5000, NOW)).toBe(true);
    expect(isStaleAnswer(NOW - 1000, NOW - 1000, NOW)).toBe(false);
    expect(isStaleAnswer(NOW - 1000, NOW - 10, NOW)).toBe(false);
  });

  it("is never stale when nothing is stored yet, or when the sender gave no time", () => {
    expect(isStaleAnswer(undefined, NOW - 5000, NOW)).toBe(false);
    expect(isStaleAnswer(NOW - 1000, undefined, NOW)).toBe(false);
    expect(isStaleAnswer(NOW - 1000, "not a number", NOW)).toBe(false);
  });

  it("does not trust a time in the future, so a fast clock can't make real answers look old", () => {
    expect(trustedStamp(NOW + CLOCK_SKEW_MS + 1, NOW)).toBeUndefined();
    expect(trustedStamp(NOW + CLOCK_SKEW_MS, NOW)).toBe(NOW + CLOCK_SKEW_MS);
    expect(isStaleAnswer(NOW - 1000, NOW + 60_000, NOW)).toBe(false);
  });

  it("accepts the time as a number or as numeric text, and rejects zero, negatives and junk", () => {
    expect(trustedStamp(NOW - 1, NOW)).toBe(NOW - 1);
    expect(trustedStamp(String(NOW - 1), NOW)).toBe(NOW - 1);
    for (const bad of [0, -5, "", "abc", null, undefined, NaN, {}]) expect(trustedStamp(bad, NOW)).toBeUndefined();
  });
});
