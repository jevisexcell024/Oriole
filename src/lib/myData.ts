import { api } from "@/lib/api";
import type { ExamListItem } from "@shared/types";

// The student's own exam list and summary numbers, shared by everything that needs them.
//
//  - One request at a time: the student shell asks for the exam list (to know whether an exam is running) at the
//    same moment the dashboard does, and each answer costs the server a scan of every exam, registration and
//    attempt. Callers that ask while a request is already on its way get that same answer.
//  - A few seconds of reuse, so moving between pages doesn't repeat it.
//  - The last answer is kept, so a page can show it at once when the student comes back and refresh it quietly.
//
// Everything is stored against the user it was fetched for and dropped on sign-out, so one student's numbers can
// never show up for the next person on the same browser.

/** How long an answer counts as fresh enough to hand out again without asking the server. */
export const EXAMS_FRESH_MS = 5_000;

export interface MySummary { enrolled: number; completed: number; pending: number; awaitingApproval: number; avgScore: number | null; passed: number; streak: number; }

interface Entry<T> { userId: string; at: number; value: T }
interface Flight<T> { userId: string; promise: Promise<T> }

let examsLast: Entry<ExamListItem[]> | null = null;
let examsFlight: Flight<ExamListItem[]> | null = null;
let summaryLast: Entry<MySummary> | null = null;
let summaryFlight: Flight<MySummary> | null = null;

/** The last exam list fetched for this user, however old, or null. For showing something while a refresh runs. */
export function peekExams(userId: string | undefined): ExamListItem[] | null {
  return userId && examsLast && examsLast.userId === userId ? examsLast.value : null;
}
export function peekSummary(userId: string | undefined): MySummary | null {
  return userId && summaryLast && summaryLast.userId === userId ? summaryLast.value : null;
}

/** The exam list: reused if fetched in the last few seconds, shared if a request is already running, fetched otherwise. */
export function loadExams(userId: string, now: number = Date.now()): Promise<ExamListItem[]> {
  if (examsLast && examsLast.userId === userId && now - examsLast.at < EXAMS_FRESH_MS) return Promise.resolve(examsLast.value);
  if (examsFlight && examsFlight.userId === userId) return examsFlight.promise;
  const promise: Promise<ExamListItem[]> = api.get<{ items: ExamListItem[] }>("/exams")
    .then((d) => { examsLast = { userId, at: Date.now(), value: d.items }; return d.items; })
    .finally(() => { if (examsFlight?.promise === promise) examsFlight = null; });
  examsFlight = { userId, promise };
  return promise;
}

/** The summary numbers: always asked fresh, but shared if a request is already running. */
export function loadSummary(userId: string): Promise<MySummary> {
  if (summaryFlight && summaryFlight.userId === userId) return summaryFlight.promise;
  const promise: Promise<MySummary> = api.get<MySummary>("/my/summary")
    .then((s) => { summaryLast = { userId, at: Date.now(), value: s }; return s; })
    .finally(() => { if (summaryFlight?.promise === promise) summaryFlight = null; });
  summaryFlight = { userId, promise };
  return promise;
}

/** Forget everything. Called on sign-out. */
export function clearMyData(): void {
  examsLast = null; examsFlight = null; summaryLast = null; summaryFlight = null;
}
