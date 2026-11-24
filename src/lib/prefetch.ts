// Loads a page's code BEFORE it is clicked, so the click does not wait for the download. Every page is its own file (see main.tsx); the
// first visit to one used to cost a download, on top of the server's answer. Importing the same page here and in main.tsx gives the
// same file, so this only warms the browser's copy.

import { warmSwr } from "@/lib/api";

type Loader = () => Promise<unknown>;

/** [address pattern, loader] — `:x` stands for any one piece of the address. */
const PAGES: [RegExp, Loader][] = [
  [/^\/dashboard$/, () => import("@/pages/Dashboard")],
  [/^\/exams$/, () => import("@/pages/Exams")],
  [/^\/results$/, () => import("@/pages/MyResults")],
  [/^\/practice$/, () => import("@/pages/PracticeTests")],
  [/^\/profile$/, () => import("@/pages/Profile")],
  [/^\/announcements$/, () => import("@/pages/StudentAnnouncements")],
  [/^\/certificates$/, () => import("@/pages/Certificates")],
  [/^\/exams\/[^/]+\/checkin$/, () => import("@/pages/Checkin")],
  [/^\/attempts\/[^/]+\/session$/, () => import("@/pages/Session")],
  [/^\/attempts\/[^/]+\/result$/, () => import("@/pages/Result")],
  [/^\/admin\/dashboard$/, () => import("@/pages/AdminDashboard")],
  [/^\/admin\/exams$/, () => import("@/pages/AdminExams")],
  [/^\/admin\/exams\/[^/]+$/, () => import("@/pages/ExamBuilder")],
  [/^\/admin\/exams-library$/, () => import("@/pages/AdminExamLibrary")],
  [/^\/admin\/scheduler$/, () => import("@/pages/AdminScheduler")],
  [/^\/admin\/results$/, () => import("@/pages/AdminResults")],
  [/^\/admin\/grading$/, () => import("@/pages/AdminGrading")],
  [/^\/admin\/live$/, () => import("@/pages/AdminLiveMonitor")],
  [/^\/admin\/candidates$/, () => import("@/pages/AdminCandidates")],
  [/^\/admin\/students$/, () => import("@/pages/StudentsSIS")],
  [/^\/admin\/classes$/, () => import("@/pages/AdminClasses")],
  [/^\/admin\/violations$/, () => import("@/pages/AdminViolations")],
  [/^\/admin\/integrity$/, () => import("@/pages/AdminIntegrity")],
  [/^\/admin\/analytics$/, () => import("@/pages/AdminAnalytics")],
  [/^\/admin\/settings$/, () => import("@/pages/AdminSettings")],
];

const started = new Set<string>();

/** True on a connection where fetching pages nobody asked for yet would cost the person real data or slow them down. */
export function connectionIsTight(): boolean {
  const c = (navigator as unknown as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!c && (c.saveData === true || c.effectiveType === "slow-2g" || c.effectiveType === "2g");
}

/** Starts loading the code for this address (once). Quietly does nothing for addresses it doesn't know, or on a tight connection. */
export function prefetchRoute(pathname: string): void {
  if (started.has(pathname) || connectionIsTight()) return;
  const hit = PAGES.find(([re]) => re.test(pathname));
  if (!hit) return;
  started.add(pathname);
  hit[1]().catch(() => started.delete(pathname)); // a failed download is simply tried again next time
}

/** Which server answers a page asks for first (the ones its `getSwr` calls use), so they can be fetched while the pointer is still on the link. */
const PAGE_DATA: [RegExp, string[]][] = [
  [/^\/admin\/exams$/, ["/admin/exams-overview"]],
  [/^\/admin\/grading$/, ["/admin/grading/queue"]],
  [/^\/admin\/results$/, ["/admin/results", "/admin/results-by-cohort"]],
  [/^\/admin\/candidates$/, ["/admin/students"]],
  [/^\/admin\/students$/, ["/admin/students"]],
  [/^\/admin\/scheduler$/, ["/admin/exams"]],
  [/^\/results$/, ["/my/results"]],
  [/^\/certificates$/, ["/certificates"]],
];
const warmedAt = new Map<string, number>();

/** The pointer is on a link: start fetching that page's data, so it is often already here when the click lands. At most once every 20 s per answer. */
export function warmPageData(pathname: string): void {
  if (connectionIsTight()) return;
  const hit = PAGE_DATA.find(([re]) => re.test(pathname));
  if (!hit) return;
  for (const path of hit[1]) {
    const last = warmedAt.get(path) ?? 0;
    if (Date.now() - last < 20_000) continue;
    warmedAt.set(path, Date.now());
    warmSwr(path);
  }
}

/** The pages a student / staff member opens most, in the order to warm them. */
export const STUDENT_FIRST = ["/exams", "/results", "/dashboard"];
export const STAFF_FIRST = ["/admin/exams", "/admin/results", "/admin/grading", "/admin/live", "/admin/candidates", "/admin/scheduler"];

/** Runs `job` when the browser has nothing better to do (or after a short wait where that isn't supported). Returns a cancel function. */
export function whenIdle(job: () => void, timeoutMs = 2500): () => void {
  const w = window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
  if (w.requestIdleCallback) {
    const id = w.requestIdleCallback(job, { timeout: timeoutMs });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(job, 1500);
  return () => window.clearTimeout(id);
}
