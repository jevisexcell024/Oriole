import { isMobileUserAgent } from "@shared/mobileDevice";

/** True on a phone or tablet (including the Oriole phone app). Exams are taken on a computer, so the check-in page asks the student to switch. */
export function isMobileDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  // Chrome and Edge state it directly.
  const hints = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (hints?.mobile) return true;
  if (isMobileUserAgent(navigator.userAgent)) return true;
  // An iPad asks websites for the desktop version by default, so it describes itself as a Mac; a Mac with a touch screen is an iPad.
  return /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
}
