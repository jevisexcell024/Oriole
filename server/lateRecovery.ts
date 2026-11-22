// Guards for answers that arrive AFTER an exam has closed (see lateSyncEligible in grading.ts and acceptAnswer in index.ts).
//
// A student's computer can hold answers for hours when the school's internet is down, and those answers must still reach the
// admin. But the server can't see when an answer was really written: it only has the time the computer CLAIMS. These two checks
// make sure that claim is believable and that there really was an outage, so late recovery can't be used to change answers after
// the exam (a student who was online all the way to the deadline has nothing to recover).

/** How long before the deadline the server must have last heard from the student's exam page for it to count as an outage.
 *  The page talks to the server at least every ~40 seconds while it is online (control polling, answer saves), so a student who was
 *  online until time ran out was heard from within that; this is set well above it. */
export const OUTAGE_GAP_MS = 60_000;

/** The time a computer says an answer was written, as a number — or undefined if it didn't give a real one. A missing value, an
 *  empty string, null, zero or a negative number is NOT a time (Number(null) is 0, which would look like "long ago"). */
export function parseSavedAt(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Was the student's exam page out of contact with the server before the deadline? `lastContactMs` is when the server last heard
 * from the open attempt before time ran out (undefined if it doesn't know, for example after a server restart: then we don't
 * hold it against the student).
 */
export function outageEvidence(lastContactMs: number | undefined, deadlineMs: number): boolean {
  if (lastContactMs === undefined) return true;
  return deadlineMs - lastContactMs >= OUTAGE_GAP_MS;
}
