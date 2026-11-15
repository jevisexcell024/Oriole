import { describe, it, expect, vi, afterEach } from "vitest";
import { pollUntil } from "../server/db.ts";

afterEach(() => { vi.useRealTimers(); });

describe("pollUntil (re-checking the single-instance lock)", () => {
  it("keeps trying until it succeeds, then calls onDone once and stops", async () => {
    vi.useFakeTimers();
    const results = [false, false, true];
    const tryOnce = vi.fn(async () => results.shift() ?? true);
    const onDone = vi.fn();
    pollUntil(tryOnce, 1000, onDone);

    await vi.advanceTimersByTimeAsync(2000);
    expect(onDone).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onDone).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(tryOnce).toHaveBeenCalledTimes(3);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("treats a failed attempt as 'try again later'", async () => {
    vi.useFakeTimers();
    const tryOnce = vi.fn()
      .mockRejectedValueOnce(new Error("connection refused"))
      .mockResolvedValueOnce(true);
    const onDone = vi.fn();
    pollUntil(tryOnce, 1000, onDone);
    await vi.advanceTimersByTimeAsync(2000);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("never runs two attempts at once", async () => {
    vi.useFakeTimers();
    let running = 0, peak = 0;
    const tryOnce = async () => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2500)); // slower than the interval
      running--;
      return false;
    };
    const stop = pollUntil(tryOnce, 1000, () => {});
    await vi.advanceTimersByTimeAsync(10_000);
    stop();
    expect(peak).toBe(1);
  });

  it("can be cancelled", async () => {
    vi.useFakeTimers();
    const tryOnce = vi.fn(async () => false);
    const stop = pollUntil(tryOnce, 1000, () => {});
    await vi.advanceTimersByTimeAsync(1000);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(tryOnce).toHaveBeenCalledTimes(1);
  });
});
