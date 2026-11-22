import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

it("keeps a newer locally stored answer pending when an older upload completes", async () => {
  const items = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    get length() { return items.size; },
    key: (i: number) => [...items.keys()][i] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
  });
  const { saveAnswer, getUnsyncedAnswers, getUnsyncedCount, markAnswerSynced } = await import("../src/lib/offlineStorage");
  await saveAnswer("attempt", "question", "old answer");
  const [sent] = await getUnsyncedAnswers("attempt");
  await saveAnswer("attempt", "question", "new answer");
  await markAnswerSynced(sent);
  expect(await getUnsyncedCount("attempt")).toBe(1);
  const [newer] = await getUnsyncedAnswers("attempt");
  expect(newer.value).toBe("new answer");
  await markAnswerSynced(newer);
  expect(await getUnsyncedCount("attempt")).toBe(0);
});
