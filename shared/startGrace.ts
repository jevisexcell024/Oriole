/**
 * A short settling window when a proctored exam opens. Right then the computer is often still busy with something that has
 * nothing to do with the student: the browser asking for camera access, a pop-up or "welcome" tab on a freshly set-up PC,
 * the switch into fullscreen, a notification. Those take focus for a moment, and without this window the exam flagged the
 * student before they had touched anything (and with the default limit of two flags, two such moments submit the exam).
 *
 * Inside the window the "environment" checks below are still recorded, but only as information, not as a violation. Anything
 * that takes a deliberate action (copying, pasting, screenshots, blocked shortcuts) is never covered. The exam page and the
 * server both apply this, so a browser still running an older copy of the page is covered too.
 */
export const START_GRACE_MS = 15_000;
/** While the browser's camera-permission prompt is still open the window stays open, up to this long. */
export const START_HOLD_MAX_MS = 60_000;

const START_GRACE_TYPES: ReadonlySet<string> = new Set(["tab_blur", "fullscreen_exit", "multi_monitor", "face_missing", "audio_noise"]);

export const START_GRACE_NOTE = "[while the exam was starting] ";

/** True for the kinds of flag that can be caused by the computer settling rather than by the student. */
export function isStartGraceType(type: unknown): boolean {
  return typeof type === "string" && START_GRACE_TYPES.has(type);
}

/** True while the exam is still within its first moments. `hold` keeps it open a little longer (up to START_HOLD_MAX_MS). */
export function inStartGrace(msSinceStart: number, hold = false): boolean {
  if (!Number.isFinite(msSinceStart) || msSinceStart < 0) return true; // a clock that is off: be lenient, not harsh
  return msSinceStart < START_GRACE_MS || (hold && msSinceStart < START_HOLD_MAX_MS);
}
