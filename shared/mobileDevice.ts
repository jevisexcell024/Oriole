// Whether a request or a browser comes from a phone or tablet. Exams are taken on a computer (the camera, fullscreen and lock-down checks need
// one), so starting an exam is refused from a phone or tablet, in the page (src/lib/device.ts) and on the server (server/index.ts).
//
// This goes by the browser's own description of itself, so it catches phones and tablets that say so (nearly all of them). A person who
// tells their phone's browser to "request the desktop site" looks like a computer, and no check on a website can see through that.

/** The word the Oriole phone app adds to its browser identity, so the server and the page know it is the app. */
export const ORIOLE_MOBILE_UA_TOKEN = "OrioleMobile";

const MOBILE_UA = /Android|iPhone|iPad|iPod|Windows Phone|IEMobile|Opera Mini|BlackBerry|BB10|webOS|Mobile|OrioleMobile/i;

/** True when the user agent text describes a phone or tablet. An empty or missing one is treated as a computer (some tools send none). */
export function isMobileUserAgent(userAgent: string | null | undefined): boolean {
  return !!userAgent && MOBILE_UA.test(userAgent);
}

/** The message shown (and returned by the server) when an exam is started from a phone or tablet. */
export const MOBILE_EXAM_BLOCKED_MESSAGE = "Exams can only be taken on a computer. Sign in on a laptop or desktop to start.";
