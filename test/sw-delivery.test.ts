import { describe, it, expect } from "vitest";
import fs from "node:fs";
import vm from "node:vm";

// Loads public/sw.js the way a browser would run it (with a stand-in for the worker's global scope) and takes out the delivery
// rules, so they can be tested without a browser.
function loadSw() {
  const code = fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
  const mod = { exports: {} as { deliverSaved?: (store: any, post: any, now?: number) => Promise<{ offline: boolean }> } };
  const self = { addEventListener: () => {}, location: { origin: "https://oriole.test" }, skipWaiting: () => {}, clients: { claim: () => {} } };
  vm.runInNewContext(code, { self, module: mod, URL, Promise, Map, Set, Math, Date, Array, Object, console });
  return mod.exports.deliverSaved!;
}
const deliverSaved = loadSw();

const T = 1_800_000_000_000;
const ans = (attemptId: string, q: string, over: any = {}) => ({ id: `${attemptId}:${q}`, attemptId, questionId: q, value: `v-${q}`, savedAt: T - 5000, synced: false, revision: `r-${q}`, ...over });

function setup(opts: { answers: any[]; deliveries: any[]; reply?: (body: any) => { status: number; json?: any } | Error }) {
  const s = { answers: opts.answers, deliveries: opts.deliveries, cleared: [] as string[], posts: [] as any[] };
  const store = {
    allAnswers: async () => s.answers.map((a) => ({ ...a })),
    allDeliveries: async () => s.deliveries,
    markSynced: async (a: any) => { const c = s.answers.find((x) => x.id === a.id); if (c && c.revision === a.revision) c.synced = true; },
    markRejected: async (a: any) => { const c = s.answers.find((x) => x.id === a.id); if (c && c.revision === a.revision) c.rejected = true; },
    clearAttempt: async (id: string) => { s.cleared.push(id); s.answers = s.answers.filter((a) => a.attemptId !== id); },
  };
  const post = async (body: any) => {
    s.posts.push(body);
    const r = opts.reply ? opts.reply(body) : { status: 200, json: { results: body.answers.map(() => ({ ok: true, status: 200 })), attemptStatus: body.finish ? "submitted" : "in_progress", finished: !!body.finish } };
    if (r instanceof Error) throw r;
    return r;
  };
  return { s, store, post };
}

describe("the background worker handing in saved answers (public/sw.js)", () => {
  it("delivers answers and the Finish with the saved token, then clears the computer", async () => {
    const { s, store, post } = setup({ answers: [ans("a1", "q1"), ans("a1", "q2")], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T - 9000, finishedAt: T - 6000 }] });
    const r = await deliverSaved(store, post, T);
    expect(r.offline).toBe(false);
    expect(s.posts[0]).toMatchObject({ token: "TOK", finish: false });
    expect(s.posts[0].answers.map((a: any) => a.questionId)).toEqual(["q1", "q2"]);
    expect(s.posts.at(-1).finish).toBe(true);
    expect(s.cleared).toEqual(["a1"]);
  });

  it("reports 'offline' and changes nothing when the server can't be reached, so the browser tries again later", async () => {
    const { s, store, post } = setup({ answers: [ans("a1", "q1")], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T - 9000 }], reply: () => new TypeError("Failed to fetch") });
    const r = await deliverSaved(store, post, T);
    expect(r.offline).toBe(true);
    expect(s.answers[0].synced).toBe(false);
    expect(s.cleared).toEqual([]);
  });

  it("treats a struggling server (5xx) like no connection", async () => {
    const { store, post } = setup({ answers: [ans("a1", "q1")], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T - 9000 }], reply: () => ({ status: 503 }) });
    expect((await deliverSaved(store, post, T)).offline).toBe(true);
  });

  it("skips an attempt that has no token (the page delivers those) and one whose link is no longer valid, without stopping the others", async () => {
    const { s, store, post } = setup({
      answers: [ans("noToken", "q1"), ans("bad", "q1"), ans("good", "q1")],
      deliveries: [{ attemptId: "noToken", token: "", savedAt: T - 9000 }, { attemptId: "bad", token: "BAD", savedAt: T - 9000 }, { attemptId: "good", token: "OK", savedAt: T - 9000 }],
      reply: (b) => (b.token === "BAD" ? { status: 401, json: { error: "expired" } } : { status: 200, json: { results: b.answers.map(() => ({ ok: true, status: 200 })), attemptStatus: "in_progress", finished: false } }),
    });
    const r = await deliverSaved(store, post, T);
    expect(r.offline).toBe(false);
    expect(s.answers.find((a) => a.attemptId === "good")?.synced).toBe(true);
    expect(s.answers.find((a) => a.attemptId === "bad")?.synced).toBe(false);
    expect(s.answers.find((a) => a.attemptId === "noToken")?.synced).toBe(false);
  });

  it("marks an answer the server refuses for good, and keeps the attempt's data so the student can be told", async () => {
    const { s, store, post } = setup({
      answers: [ans("a1", "q1"), ans("a1", "q2")],
      deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T - 9000, finishedAt: T - 6000 }],
      reply: (b) => ({ status: 200, json: { results: b.answers.map((a: any) => (a.questionId === "q2" ? { ok: false, status: 409 } : { ok: true, status: 200 })), attemptStatus: "submitted", finished: true } }),
    });
    await deliverSaved(store, post, T);
    expect(s.answers.find((a) => a.questionId === "q2")?.rejected).toBe(true);
    expect(s.cleared).toEqual([]);
  });

  it("does not clear an exam that is still open and was not finished", async () => {
    const { s, store, post } = setup({ answers: [ans("a1", "q1")], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T - 9000 }] });
    await deliverSaved(store, post, T);
    expect(s.answers[0].synced).toBe(true);
    expect(s.cleared).toEqual([]);
    expect(s.posts.some((p) => p.finish === true)).toBe(false);
  });

  it("clears answers older than a week instead of trying for ever", async () => {
    const old = T - 8 * 24 * 3600 * 1000;
    const { s, store, post } = setup({ answers: [ans("a1", "q1", { savedAt: old })], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: old }] });
    await deliverSaved(store, post, T);
    expect(s.cleared).toEqual(["a1"]);
    expect(s.posts).toEqual([]);
  });

  it("does nothing when there is nothing to hand in", async () => {
    const { s, store, post } = setup({ answers: [ans("a1", "q1", { synced: true })], deliveries: [{ attemptId: "a1", token: "TOK", savedAt: T }] });
    const r = await deliverSaved(store, post, T);
    expect(r.offline).toBe(false);
    expect(s.posts).toEqual([]);
  });
});

describe("what the worker keeps, and what it never caches", () => {
  const code = fs.readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

  it("only the exam's own media is cached from the API, and the media cache survives updates", () => {
    expect(code).toContain("const MEDIA_PATH = /^\\/api\\/attempts\\/[^/]+\\/media\\/[^/]+$/;");
    expect(code).toMatch(/if \(MEDIA_PATH\.test\(url\.pathname\)\)[^\n]*\n\s*if \(url\.pathname\.startsWith\("\/api"\)\) return;/);
    expect(code).toContain("k !== CACHE && k !== EXAM_MEDIA_CACHE");
  });

  it("uses the same database and media-cache names as the app's own storage code", () => {
    const storage = fs.readFileSync(new URL("../src/lib/offlineStorage.ts", import.meta.url), "utf8");
    expect(storage).toContain('const DB_NAME = "orcalis_offline"');
    expect(code).toContain('const DB_NAME = "orcalis_offline"');
    expect(storage).toContain('EXAM_MEDIA_CACHE = "orcalis-exam-media-v1"');
    expect(code).toContain('const EXAM_MEDIA_CACHE = "orcalis-exam-media-v1"');
    expect(code).toContain('const SYNC_TAG = "orcalis-deliver"');
    expect(fs.readFileSync(new URL("../src/lib/backgroundDelivery.ts", import.meta.url), "utf8")).toContain('DELIVERY_SYNC_TAG = "orcalis-deliver"');
  });
});
