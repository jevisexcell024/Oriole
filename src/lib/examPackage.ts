// The exam saved on the student's computer. When an exam starts, what the server sent (questions, deadline…) is kept in the browser,
// so the exam page can reopen — after a refresh, a crash or a lost connection — without the internet. The pictures, audio and video
// are kept too (public/sw.js caches them). Everything is deleted when the exam has been handed in.
import type { Attempt, Exam, PublicQuestion } from "@shared/types";
import { savePackage, loadPackage, saveDeliveryToken, type StoredPackage } from "./offlineStorage";

/** What the server sends when an exam is opened (GET /api/attempts/:id). */
export interface ExamLoad {
  attempt: Attempt;
  exam: Exam;
  questions: PublicQuestion[];
  answers: { questionId: string; value: string }[];
  /** The server's hard close for this attempt (ISO). */
  deadlineAt: string;
  /** The server's clock at that moment (ISO) — the countdown is measured from it. */
  serverNow: string;
  codeRunner?: boolean;
  /** Lets this computer hand the answers in later with no sign-in (see server/auth.ts deliveryToken). */
  deliveryToken?: string;
}

/**
 * The saved copy, with the countdown moved forward by the time that has passed since it was saved. The server's clock reading in
 * the copy is old; adding the time since (by this computer's clock) gives the time left now. A computer clock set backwards
 * never gives extra time (the elapsed time is never negative).
 */
export function anchorServerNow(pkg: { savedAt: number; data: ExamLoad }, nowMs: number): ExamLoad {
  const base = new Date(pkg.data.serverNow).getTime();
  const elapsed = Math.max(0, nowMs - pkg.savedAt);
  return { ...pkg.data, serverNow: new Date(base + elapsed).toISOString() };
}

/** Keeps the exam, and the token that lets its answers be handed in later, on this computer. Never throws. */
export async function rememberExam(attemptId: string, load: ExamLoad, nowMs: number = Date.now()): Promise<void> {
  try {
    await savePackage({ attemptId, savedAt: nowMs, data: load });
    if (load.deliveryToken) await saveDeliveryToken(attemptId, load.deliveryToken);
  } catch { /* storage full or blocked: the exam still works while online */ }
}

const tickKey = (attemptId: string) => `orcalis_tick_${attemptId}`;

/** While the exam is open, remembers the latest time this computer's clock showed. If the clock is set BACK and the saved exam is
 *  reopened offline, the countdown would otherwise restart from where it was saved and hand out extra time; with this, time can
 *  only move forward. (The key contains the attempt id, so it is removed with the rest by cleanupAttempt.) */
export function noteExamTick(attemptId: string, nowMs: number = Date.now()): void {
  try { if (typeof localStorage !== "undefined") localStorage.setItem(tickKey(attemptId), String(nowMs)); } catch { /* storage full or blocked */ }
}
function lastTick(attemptId: string): number {
  try { return typeof localStorage === "undefined" ? 0 : Number(localStorage.getItem(tickKey(attemptId))) || 0; } catch { return 0; }
}

/** The saved exam, ready to show (countdown moved forward), or null if this computer has none. Never throws. */
export async function recallExam(attemptId: string, nowMs: number = Date.now()): Promise<ExamLoad | null> {
  try {
    const pkg: StoredPackage | null = await loadPackage(attemptId);
    if (!pkg?.data) return null;
    // Never earlier than the latest time seen while the exam was open (see noteExamTick).
    return anchorServerNow({ savedAt: pkg.savedAt, data: pkg.data as ExamLoad }, Math.max(nowMs, lastTick(attemptId)));
  } catch { return null; }
}

const MAX_MEDIA_BYTES = 30 * 1024 * 1024;

/**
 * Downloads the exam's pictures, audio and video one by one while there is internet, so they still show if the connection drops.
 * public/sw.js stores each one as it goes past. Runs after the exam is on screen, never in parallel (so a whole lab starting at
 * once doesn't flood the Wi-Fi), and skips anything over 30 MB. Returns how many files were saved.
 */
export async function prefetchExamMedia(questions: Pick<PublicQuestion, "mediaUrls">[], isCancelled: () => boolean = () => false): Promise<number> {
  if (typeof navigator === "undefined" || !navigator.onLine || !navigator.serviceWorker?.controller) return 0;
  const urls = [...new Set(questions.flatMap((q) => q.mediaUrls ?? []))];
  let saved = 0;
  for (const url of urls) {
    if (isCancelled() || !navigator.onLine) break;
    try {
      const res = await fetch(url, { credentials: "include" });
      const size = Number(res.headers.get("content-length") ?? 0);
      if (!res.ok || size > MAX_MEDIA_BYTES) { await res.body?.cancel().catch(() => {}); continue; }
      await res.arrayBuffer();
      saved++;
    } catch { /* offline now, or the file is missing: the exam still works, that item just won't show offline */ }
  }
  return saved;
}
