import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, getRecent, getSwr, peekRecent, warmSwr } from "../src/lib/api.ts";

// A fake server: every path answers with whatever `answers[path]` holds right now, and each call is counted.
let answers: Record<string, unknown>;
let calls: string[];
let hold: Promise<void> | null;

beforeEach(() => {
  answers = {};
  calls = [];
  hold = null;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = url.replace(/^\/api/, "");
    calls.push(`${init?.method ?? "GET"} ${path}`);
    if (hold) await hold;
    const body = JSON.parse(JSON.stringify(answers[path] ?? {}));
    return { ok: true, status: 200, json: async () => body } as Response;
  });
  // forget everything the previous test left behind (any change we send clears the stores)
  return api.post("/__reset");
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("getSwr (show the last answer at once, then the fresh one)", () => {
  it("asks the server on the first visit and shows only the fresh answer", async () => {
    answers["/x"] = { n: 1 };
    const seen: unknown[] = [];
    const fresh = await getSwr("/x", (d) => seen.push(d));
    expect(seen).toEqual([{ n: 1 }]);
    expect(fresh).toEqual({ n: 1 });
  });

  it("on a return visit, shows the earlier answer immediately, then updates it if the server now says something different", async () => {
    answers["/x"] = { n: 1 };
    await getSwr("/x", () => {});
    answers["/x"] = { n: 2 };
    const seen: unknown[] = [];
    let secondResolved = false;
    hold = new Promise((r) => setTimeout(r, 30));
    const p = getSwr("/x", (d) => seen.push(d)).then(() => { secondResolved = true; });
    expect(seen).toEqual([{ n: 1 }]);   // straight away, before the server has answered
    expect(secondResolved).toBe(false);
    await p;
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it("does not call the page a second time when nothing has changed", async () => {
    answers["/x"] = { n: 1 };
    await getSwr("/x", () => {});
    const seen: unknown[] = [];
    await getSwr("/x", (d) => seen.push(d));
    expect(seen).toEqual([{ n: 1 }]); // only the instant one
  });

  it("forgets everything after any change is sent (a save, a sign-in, a sign-out)", async () => {
    answers["/x"] = { n: 1 };
    await getSwr("/x", () => {});
    await api.post("/something", { a: 1 });
    answers["/x"] = { n: 5 };
    const seen: unknown[] = [];
    await getSwr("/x", (d) => seen.push(d));
    expect(seen).toEqual([{ n: 5 }]); // no old answer shown first
  });

  it("does not keep an answer that was on its way when a change went out", async () => {
    answers["/x"] = { n: 1 };
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    const slow = getSwr("/x", () => {});          // asked before the change, answers after it
    await Promise.resolve();
    hold = null;
    await api.post("/save", {});                   // the change
    release();
    await slow;
    answers["/x"] = { n: 2 };
    const seen: unknown[] = [];
    await getSwr("/x", (d) => seen.push(d));
    expect(seen).toEqual([{ n: 2 }]);              // the old n:1 was not remembered
  });

  it("passes a failure on, and never calls the page with anything", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: false, status: 500, json: async () => ({ error: "down" }) }) as Response);
    const seen: unknown[] = [];
    await expect(getSwr("/x", (d) => seen.push(d))).rejects.toThrow("down");
    expect(seen).toEqual([]);
  });
});

describe("warmSwr (fetch before the click)", () => {
  it("makes the next getSwr start from what was fetched", async () => {
    answers["/y"] = { n: 7 };
    warmSwr("/y");
    await new Promise((r) => setTimeout(r, 20));
    const seen: unknown[] = [];
    hold = new Promise(() => {}); // the server never answers again: only the warmed copy can be shown
    void getSwr("/y", (d) => seen.push(d));
    expect(seen).toEqual([{ n: 7 }]);
  });

  it("ignores a failure quietly", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    expect(() => warmSwr("/z")).not.toThrow();
    await new Promise((r) => setTimeout(r, 10));
  });
});

describe("getRecent (the sidebar's one-minute memory)", () => {
  it("asks once for callers who ask together, remembers the answer, and forgets it on any change", async () => {
    answers["/lic"] = { plan: "Starter" };
    const [a, b] = await Promise.all([getRecent("/lic"), getRecent("/lic")]);
    expect(a).toEqual({ plan: "Starter" });
    expect(b).toEqual({ plan: "Starter" });
    expect(calls.filter((c) => c === "GET /lic")).toHaveLength(1);
    expect(peekRecent("/lic")).toEqual({ plan: "Starter" });
    await api.post("/anything");
    expect(peekRecent("/lic")).toBeUndefined();
  });
});
