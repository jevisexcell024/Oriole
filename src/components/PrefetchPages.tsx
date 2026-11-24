import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { isStaff } from "@/lib/roles";
import { prefetchRoute, warmPageData, whenIdle, STAFF_FIRST, STUDENT_FIRST } from "@/lib/prefetch";

/** True while a student is taking an exam: nothing extra is downloaded then, so the exam keeps the whole connection. */
const inExam = (pathname: string) => /^\/attempts\/[^/]+\/session$/.test(pathname);

/**
 * Makes clicks feel quicker by fetching a page's code before it is needed:
 *  - the moment a pointer, a finger or the keyboard reaches a link, the page behind it starts loading;
 *  - once signed in and idle, the pages that person opens most are loaded quietly, one at a time;
 *  - on the check-in page, the exam page itself is loaded, so "Start" does not wait for it.
 * Renders nothing. Skipped on a data-saver or very slow connection, and while an exam is being taken.
 */
export function PrefetchPages() {
  const { user } = useAuth();
  const { pathname } = useLocation();

  useEffect(() => {
    const onIntent = (e: Event) => {
      if (inExam(location.pathname)) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.origin !== location.origin) return;
      prefetchRoute(a.pathname);
      warmPageData(a.pathname);
    };
    const events = ["pointerover", "focusin", "touchstart"] as const;
    for (const name of events) document.addEventListener(name, onIntent, { passive: true });
    return () => { for (const name of events) document.removeEventListener(name, onIntent); };
  }, []);

  const userId = user?.id;
  const staff = !!user && isStaff(user.role);
  useEffect(() => {
    if (!userId || inExam(location.pathname)) return;
    let cancelled = false;
    let cancelIdle = () => {};
    const warm = (paths: string[]) => {
      const next = paths[0];
      if (next === undefined || cancelled || inExam(location.pathname)) return;
      prefetchRoute(next);
      cancelIdle = whenIdle(() => warm(paths.slice(1)), 4000); // one page per idle moment, never a burst
    };
    cancelIdle = whenIdle(() => warm(staff ? STAFF_FIRST : STUDENT_FIRST));
    return () => { cancelled = true; cancelIdle(); };
  }, [userId, staff]);

  useEffect(() => {
    if (!userId || !/^\/exams\/[^/]+\/checkin$/.test(pathname)) return;
    return whenIdle(() => prefetchRoute("/attempts/x/session"));
  }, [userId, pathname]);

  // While an exam is open, load the result page's code (a small file) once, so that when the exam ends — by Submit, by the clock or
  // because of a violation — the student is not left waiting for it. This is the only thing fetched during an exam.
  useEffect(() => {
    if (!userId || !inExam(pathname)) return;
    return whenIdle(() => prefetchRoute("/attempts/x/result"));
  }, [userId, pathname]);

  return null;
}
