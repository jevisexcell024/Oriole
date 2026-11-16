import { describe, it, expect, vi, beforeEach } from "vitest";

const get = vi.fn();
vi.mock("@/lib/api", () => ({ api: { get: (...a: unknown[]) => get(...a) } }));

import { loadExams, loadSummary, peekExams, peekSummary, clearMyData, EXAMS_FRESH_MS } from "../src/lib/myData.ts";

const list = (...ids: string[]) => ({ items: ids.map((id) => ({ registration: { id } })) });
const summary = { enrolled: 1, completed: 1, pending: 0, awaitingApproval: 0, avgScore: 70, passed: 1, streak: 2 };

beforeEach(() => { get.mockReset(); clearMyData(); });

describe("exam list sharing", () => {
  it("answers callers that ask at the same moment with one request", async () => {
    get.mockResolvedValue(list("a"));
    const [x, y] = await Promise.all([loadExams("u1"), loadExams("u1")]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(x).toBe(y);
  });

  it("reuses a fresh answer, and asks again once it is old", async () => {
    get.mockResolvedValue(list("a"));
    const t0 = Date.now();
    await loadExams("u1", t0);
    await loadExams("u1", t0 + EXAMS_FRESH_MS - 1);
    expect(get).toHaveBeenCalledTimes(1);
    await loadExams("u1", t0 + EXAMS_FRESH_MS + 1000);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("never hands one student's list to another", async () => {
    get.mockResolvedValueOnce(list("mine")).mockResolvedValueOnce(list("theirs"));
    await loadExams("u1");
    expect(peekExams("u2")).toBeNull();
    const other = await loadExams("u2");
    expect(get).toHaveBeenCalledTimes(2);
    expect(other[0].registration.id).toBe("theirs");
  });

  it("keeps the last list to show while refreshing, and drops it on sign-out", async () => {
    get.mockResolvedValue(list("a"));
    expect(peekExams("u1")).toBeNull();
    await loadExams("u1");
    expect(peekExams("u1")?.[0].registration.id).toBe("a");
    expect(peekExams(undefined)).toBeNull();
    clearMyData();
    expect(peekExams("u1")).toBeNull();
  });

  it("lets a failed request be retried, and keeps the earlier list", async () => {
    get.mockResolvedValueOnce(list("a"));
    const t0 = Date.now();
    await loadExams("u1", t0);
    get.mockRejectedValueOnce(new Error("offline"));
    await expect(loadExams("u1", t0 + EXAMS_FRESH_MS + 1000)).rejects.toThrow("offline");
    expect(peekExams("u1")?.[0].registration.id).toBe("a");
    get.mockResolvedValueOnce(list("b"));
    expect((await loadExams("u1", t0 + EXAMS_FRESH_MS + 2000))[0].registration.id).toBe("b");
  });
});

describe("summary sharing", () => {
  it("shares a request in flight but always refreshes afterwards", async () => {
    get.mockResolvedValue(summary);
    await Promise.all([loadSummary("u1"), loadSummary("u1")]);
    expect(get).toHaveBeenCalledTimes(1);
    await loadSummary("u1");
    expect(get).toHaveBeenCalledTimes(2);
    expect(peekSummary("u1")).toEqual(summary);
    expect(peekSummary("u2")).toBeNull();
  });
});
