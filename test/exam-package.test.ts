import { describe, it, expect, afterEach, vi } from "vitest";
import { anchorServerNow, type ExamLoad } from "../src/lib/examPackage.ts";

afterEach(() => vi.unstubAllGlobals());

const load = (over: Partial<ExamLoad> = {}): ExamLoad => ({
  attempt: { id: "a1", status: "in_progress" } as never, exam: { id: "e1", title: "Maths" } as never, questions: [], answers: [],
  deadlineAt: "2026-11-22T12:00:00.000Z", serverNow: "2026-11-22T10:00:00.000Z", ...over,
});

describe("reopening a saved exam", () => {
  it("moves the countdown on by the time since it was saved", () => {
    const saved = { savedAt: 1_000_000, data: load() };
    const out = anchorServerNow(saved, 1_000_000 + 90_000);
    expect(new Date(out.serverNow).getTime()).toBe(new Date("2026-11-22T10:01:30.000Z").getTime());
    expect(out.deadlineAt).toBe(saved.data.deadlineAt); // the server's deadline never moves
  });

  it("never gives extra time if the computer's clock was set back", () => {
    const out = anchorServerNow({ savedAt: 1_000_000, data: load() }, 1_000_000 - 3_600_000);
    expect(out.serverNow).toBe("2026-11-22T10:00:00.000Z");
  });

  it("does not change the saved copy", () => {
    const data = load();
    anchorServerNow({ savedAt: 1, data }, 99_999_999);
    expect(data.serverNow).toBe("2026-11-22T10:00:00.000Z");
  });
});

describe("saving and recalling the exam on the computer (browser storage fallback)", () => {
  function stubStorage() {
    const items = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() { return items.size; },
      key: (i: number) => [...items.keys()][i] ?? null,
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => { items.set(k, v); },
      removeItem: (k: string) => { items.delete(k); },
    });
    return items;
  }

  it("keeps the exam and the delivery token, and gives the exam back with the countdown moved on", async () => {
    stubStorage();
    const { rememberExam, recallExam } = await import("../src/lib/examPackage.ts");
    const { getDelivery } = await import("../src/lib/offlineStorage.ts");
    await rememberExam("a1", load({ deliveryToken: "TOKEN" }), 5_000_000);
    const back = await recallExam("a1", 5_000_000 + 60_000);
    expect(back?.exam.title).toBe("Maths");
    expect(new Date(back!.serverNow).getTime()).toBe(new Date("2026-11-22T10:01:00.000Z").getTime());
    expect((await getDelivery("a1"))?.token).toBe("TOKEN");
  });

  it("a clock set back can't hand out extra time: the latest time seen while the exam was open is the floor", async () => {
    stubStorage();
    const { rememberExam, recallExam, noteExamTick } = await import("../src/lib/examPackage.ts");
    await rememberExam("a1", load(), 5_000_000);
    noteExamTick("a1", 5_000_000 + 300_000);                      // five minutes into the exam, the page last noted the time
    const rewound = await recallExam("a1", 5_000_000 + 10_000);   // reopened with the clock set back to 10 s after saving
    expect(new Date(rewound!.serverNow).getTime()).toBe(new Date("2026-11-22T10:05:00.000Z").getTime()); // still five minutes in
  });

  it("gives nothing back for an exam that was never saved", async () => {
    stubStorage();
    const { recallExam } = await import("../src/lib/examPackage.ts");
    expect(await recallExam("nope")).toBeNull();
  });

  it("remembers that the student finished, and never forgets it when the exam is opened again", async () => {
    stubStorage();
    const { saveDeliveryToken, markFinished, getDelivery, listAttemptsAwaitingDelivery } = await import("../src/lib/offlineStorage.ts");
    await saveDeliveryToken("a1", "T1");
    expect(await listAttemptsAwaitingDelivery()).toEqual([]);
    await markFinished("a1", 12345);
    await saveDeliveryToken("a1", "T2"); // a fresh token when the exam loads again
    const d = await getDelivery("a1");
    expect(d).toMatchObject({ token: "T2", finishedAt: 12345 });
    expect(await listAttemptsAwaitingDelivery()).toEqual(["a1"]);
  });

  it("lists attempts that have answers waiting, and stops listing an answer once it is sent or refused", async () => {
    stubStorage();
    const { saveAnswer, getUnsyncedAnswers, markAnswerSynced, markAnswerRejected, listAttemptsAwaitingDelivery, getRejectedAnswers } = await import("../src/lib/offlineStorage.ts");
    await saveAnswer("a1", "q1", "x");
    await saveAnswer("a1", "q2", "y");
    await saveAnswer("a2", "q1", "z");
    expect((await listAttemptsAwaitingDelivery()).sort()).toEqual(["a1", "a2"]);
    const [first, second] = await getUnsyncedAnswers("a1");
    await markAnswerSynced(first);
    await markAnswerRejected(second);
    expect(await getUnsyncedAnswers("a1")).toEqual([]);
    expect((await getRejectedAnswers("a1")).map((a) => a.questionId)).toEqual([second.questionId]);
    expect(await listAttemptsAwaitingDelivery()).toEqual(["a2"]);
  });
});
