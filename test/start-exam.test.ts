import { afterEach, describe, expect, it, vi } from "vitest";
import { startExam } from "../src/lib/startExam";

afterEach(() => vi.unstubAllGlobals());

function fakeDocument(options: { alreadyFullscreen?: boolean; rejectFullscreen?: boolean } = {}) {
  const doc = {
    fullscreenElement: null as object | null,
    documentElement: { requestFullscreen: vi.fn() },
    exitFullscreen: vi.fn(),
  };
  if (options.alreadyFullscreen) doc.fullscreenElement = doc.documentElement;
  doc.documentElement.requestFullscreen.mockImplementation(async () => {
    if (options.rejectFullscreen) throw new Error("Browser refused fullscreen");
    doc.fullscreenElement = doc.documentElement;
  });
  doc.exitFullscreen.mockImplementation(async () => { doc.fullscreenElement = null; });
  vi.stubGlobal("document", doc);
  return doc;
}

describe("starting an exam", () => {
  it("requests fullscreen directly on the click, before waiting for check-in", async () => {
    const doc = fakeDocument();
    let finishCheckIn!: () => void;
    const checkIn = vi.fn(() => new Promise<void>((resolve) => { finishCheckIn = resolve; }));
    const createAttempt = vi.fn(async () => ({ id: "attempt" }));
    const result = startExam({ fullscreen: true, checkIn, createAttempt });
    expect(doc.documentElement.requestFullscreen).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(checkIn).toHaveBeenCalledOnce());
    expect(createAttempt).not.toHaveBeenCalled();
    finishCheckIn();
    await expect(result).resolves.toEqual({ id: "attempt" });
    expect(doc.fullscreenElement).toBe(doc.documentElement);
  });

  it("continues to the session fallback if the browser refuses fullscreen", async () => {
    const doc = fakeDocument({ rejectFullscreen: true });
    const createAttempt = vi.fn(async () => "attempt");
    await expect(startExam({ fullscreen: true, checkIn: async () => {}, createAttempt })).resolves.toBe("attempt");
    expect(doc.fullscreenElement).toBeNull();
    expect(createAttempt).toHaveBeenCalledOnce();
  });

  it("leaves fullscreen on a failed check-in and does not create an attempt", async () => {
    const doc = fakeDocument();
    const createAttempt = vi.fn(async () => "attempt");
    await expect(startExam({ fullscreen: true, checkIn: async () => { throw new Error("Check-in failed"); }, createAttempt })).rejects.toThrow("Check-in failed");
    expect(createAttempt).not.toHaveBeenCalled();
    expect(doc.exitFullscreen).toHaveBeenCalledOnce();
  });

  it("keeps a fullscreen session the student had already opened", async () => {
    const doc = fakeDocument({ alreadyFullscreen: true });
    await expect(startExam({ fullscreen: true, checkIn: async () => {}, createAttempt: async () => { throw new Error("Start failed"); } })).rejects.toThrow("Start failed");
    expect(doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
    expect(doc.exitFullscreen).not.toHaveBeenCalled();
  });

  it("does not request fullscreen when the exam does not require it", async () => {
    const doc = fakeDocument();
    await startExam({ fullscreen: false, checkIn: async () => {}, createAttempt: async () => "attempt" });
    expect(doc.documentElement.requestFullscreen).not.toHaveBeenCalled();
  });
});
