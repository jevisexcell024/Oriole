// Detect whether the page is running inside the Oriole Exam Browser (the Windows app in /oriole-browser).
//
// Like lib/seb.ts this is only a UX aid: it decides whether to show the "open in the Oriole Browser" gate before a request is
// made. The authoritative check is on the server (server/lockedBrowser.ts): without the app's proof on every request, a student
// gets no exam data and can't submit, whatever this returns.
import { orioleLaunchUrl, orioleVersionFromUserAgent } from "@shared/orioleBrowser";

/** What the app makes available to the page (src/preload.ts in /oriole-browser). */
interface OrioleBridge {
  isOrioleBrowser: true;
  version: string;
  /** Tells the app the exam is over, so it can release the lock-down and let the student close it. */
  finish?: () => void;
}

function bridge(): OrioleBridge | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { orioleBrowser?: OrioleBridge }).orioleBrowser;
}

export function isRunningInOrioleBrowser(): boolean {
  if (bridge()?.isOrioleBrowser) return true;
  return typeof navigator !== "undefined" && orioleVersionFromUserAgent(navigator.userAgent) !== null;
}

/** A link that opens THIS page in the app (works once the app is installed on the computer). */
export function orioleBrowserHref(pageUrl: string = typeof location === "undefined" ? "" : location.href): string {
  return orioleLaunchUrl(pageUrl);
}

/** The exam is over: the app (if this is the app) lets go of the lock-down. Does nothing in an ordinary browser. */
export function releaseOrioleBrowser(): void {
  try { bridge()?.finish?.(); } catch { /* not in the app */ }
}
