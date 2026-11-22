import { describe, it, expect, beforeEach } from "vitest";
import { deliverAttempt, deliverAll, type DeliveryDeps } from "../src/lib/delivery.ts";
import { ApiError } from "../src/lib/api.ts";
import type { StoredAnswer, StoredDelivery } from "../src/lib/offlineStorage.ts";

const A = "att1";
const ans = (q: string, over: Partial<StoredAnswer> = {}): StoredAnswer => ({
  id: `${A}:${q}`, attemptId: A, questionId: q, value: `value-${q}`, savedAt: Date.now() - 1000, synced: false, revision: `rev-${q}`, ...over,
});

/** An in-memory computer + a scripted server. */
function world(opts: { answers?: StoredAnswer[]; delivery?: Partial<StoredDelivery> | null; server?: (path: string, body: any) => unknown | Promise<unknown> } = {}) {
  const w = {
    answers: opts.answers ?? [ans("q1"), ans("q2")],
    delivery: (opts.delivery === null ? null : { attemptId: A, token: "tok", savedAt: Date.now(), ...opts.delivery }) as StoredDelivery | null,
    cleared: [] as string[],
    posts: [] as { path: string; body: any }[],
  };
  const okServer = (_path: string, body: any) => ({
    results: (body.answers ?? []).map(() => ({ ok: true, status: 200 })),
    attemptStatus: body.finish ? "submitted" : "in_progress",
    finished: !!body.finish,
  });
  const deps: DeliveryDeps = {
    post: async (path, body) => { w.posts.push({ path, body }); return (opts.server ?? okServer)(path, body); },
    listAttempts: async () => [...new Set(w.answers.filter((a) => !a.synced && !a.rejected).map((a) => a.attemptId))],
    // copies, like the real storage returns — what was read must not change when the stored answer is edited afterwards
    getUnsynced: async (id) => w.answers.filter((a) => a.attemptId === id && !a.synced && !a.rejected).map((a) => ({ ...a })),
    getRejected: async (id) => w.answers.filter((a) => a.attemptId === id && a.rejected).map((a) => ({ ...a })),
    markSynced: async (a) => { const c = w.answers.find((x) => x.id === a.id); if (c && c.revision === a.revision) c.synced = true; },
    markRejected: async (a) => { const c = w.answers.find((x) => x.id === a.id); if (c && c.revision === a.revision) c.rejected = true; },
    getDelivery: async () => w.delivery,
    clearAttempt: async (id) => { w.cleared.push(id); w.answers = w.answers.filter((a) => a.attemptId !== id); w.delivery = null; },
    isNetworkFailure: (e) => !(e instanceof ApiError),
  };
  return { w, deps };
}

describe("handing in the answers saved on a computer", () => {
  it("sends them with the delivery token (no sign-in), and clears the computer once the exam is closed", async () => {
    const { w, deps } = world({ delivery: { finishedAt: Date.now() } });
    const r = await deliverAttempt(A, deps);
    expect(w.posts[0].path).toBe("/deliver");
    expect(w.posts[0].body.token).toBe("tok");
    expect(w.posts[0].body.answers.map((a: any) => a.questionId)).toEqual(["q1", "q2"]);
    expect(r).toMatchObject({ sent: 2, waiting: 0, finished: true, done: true, offline: false });
    expect(w.cleared).toEqual([A]);
  });

  it("sends the Finish only after every answer is in", async () => {
    const { w, deps } = world({ delivery: { finishedAt: Date.now() } });
    await deliverAttempt(A, deps);
    expect(w.posts.map((p) => p.body.finish)).toEqual([false, true]);
  });

  it("keeps everything on the computer when the school's server can't be reached, and says so", async () => {
    const { w, deps } = world({ server: () => { throw new TypeError("Failed to fetch"); } });
    const r = await deliverAttempt(A, deps);
    expect(r).toMatchObject({ offline: true, sent: 0, waiting: 2, done: false });
    expect(w.answers.every((a) => !a.synced)).toBe(true);
    expect(w.cleared).toEqual([]);
  });

  it("treats a server that is down (503) like no connection", async () => {
    const { deps } = world({ server: () => { throw new ApiError("down", 503); } });
    const r = await deliverAttempt(A, { ...deps, isNetworkFailure: (e) => e instanceof ApiError && e.status === 503 });
    expect(r.offline).toBe(true);
  });

  it("keeps an answer the server refuses for good, tells the student, and does not clear the computer", async () => {
    const { w, deps } = world({
      delivery: { finishedAt: Date.now() },
      server: (_p, body) => ({
        results: (body.answers ?? []).map((a: any) => (a.questionId === "q2" ? { ok: false, status: 409, error: "Attempt already submitted." } : { ok: true, status: 200 })),
        attemptStatus: "submitted", finished: true,
      }),
    });
    const r = await deliverAttempt(A, deps);
    expect(r).toMatchObject({ sent: 1, rejected: 1, waiting: 0, done: false });
    expect(w.answers.find((a) => a.questionId === "q2")?.rejected).toBe(true);
    expect(w.cleared).toEqual([]);
  });

  it("an answer that failed for a passing reason (for example the exam needs Safe Exam Browser) is retried, not given up on", async () => {
    const { w, deps } = world({ server: (_p, body) => ({ results: (body.answers ?? []).map(() => ({ ok: false, status: 403 })), attemptStatus: "in_progress", finished: false }) });
    const r = await deliverAttempt(A, deps);
    expect(r).toMatchObject({ sent: 0, waiting: 2, rejected: 0 });
    expect(w.answers.every((a) => !a.synced && !a.rejected)).toBe(true);
  });

  it("does not finish or clear an exam the student is still taking (answers delivered, attempt still open)", async () => {
    const { w, deps } = world({ delivery: { finishedAt: undefined } });
    const r = await deliverAttempt(A, deps);
    expect(r).toMatchObject({ sent: 2, waiting: 0, finished: false, done: false });
    expect(w.cleared).toEqual([]);
    expect(w.posts.some((p) => p.body.finish === true)).toBe(false);
  });

  it("does not mark a newer copy as sent when the student changed the answer while the old one was being sent", async () => {
    const { w, deps } = world({ answers: [ans("q1")] });
    const original = deps.post;
    deps.post = async (path, body) => { w.answers[0].revision = "newer"; w.answers[0].value = "changed"; return original(path, body); };
    await deliverAttempt(A, deps);
    expect(w.answers[0].synced).toBe(false);
  });

  it("with no token on the computer (an older exam), uses the normal routes", async () => {
    const { w, deps } = world({ delivery: { token: "", finishedAt: Date.now() }, server: () => ({ ok: true }) });
    const r = await deliverAttempt(A, deps);
    expect(w.posts.map((p) => p.path)).toEqual([`/attempts/${A}/answer`, `/attempts/${A}/answer`, `/attempts/${A}/submit`]);
    expect(r).toMatchObject({ sent: 2, finished: true, done: true });
  });

  it("clears answers that are too old to be accepted instead of trying for ever", async () => {
    const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const { w, deps } = world({ answers: [ans("q1", { savedAt: old })], delivery: { savedAt: old } });
    const r = await deliverAttempt(A, deps);
    expect(r.done).toBe(true);
    expect(w.posts).toEqual([]);
    expect(w.cleared).toEqual([A]);
  });

  it("sends a long list in chunks", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ans(`q${i}`));
    const { w, deps } = world({ answers: many });
    await deliverAttempt(A, deps);
    expect(w.posts.filter((p) => p.body.answers.length > 0).map((p) => p.body.answers.length)).toEqual([50, 50, 20]);
  });
});

describe("handing in for every attempt on the computer", () => {
  let n = 0;
  beforeEach(() => { n++; });

  it("stops at the first attempt when there is no connection", async () => {
    const answers = [ans("q1"), { ...ans("q1"), id: "att2:q1", attemptId: "att2" }];
    const { w, deps } = world({ answers, server: () => { throw new TypeError("offline"); } });
    const results = await deliverAll(deps);
    expect(results).toHaveLength(1);
    expect(w.posts).toHaveLength(1);
    expect(n).toBeGreaterThan(0);
  });

  it("never runs two deliveries at once", async () => {
    const { deps } = world({ delivery: { finishedAt: Date.now() } });
    const [a, b] = [deliverAll(deps), deliverAll(deps)];
    expect(a).toBe(b);
    await a;
  });
});
