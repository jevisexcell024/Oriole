// The decision at the heart of saving an answer: take it as normal, take it as a late recovery, or refuse it. Kept free of the
// database and the web framework so it can be tested exhaustively (see test/answer-intake.test.ts) — this is the rule that stops
// "recover my saved answers after an outage" from becoming "change my answers after the exam".
import { outageEvidence, parseSavedAt } from "./lateRecovery.ts";

export type IntakeDecision =
  /** The exam is open and in time: a normal save. */
  | "save"
  /** The exam has closed, but this answer was written before the deadline and the student really was cut off: recovered. */
  | "late"
  /** Time has run out but the server hasn't closed the attempt yet (a short gap): an answer written before the deadline counts. */
  | "gap"
  /** The attempt has been closed and this answer can't be taken. */
  | "closed"
  /** The attempt is still open but time has run out and this answer can't be taken. */
  | "timeup";

export function decideIntake(i: {
  /** The attempt has been submitted / closed. */
  closed: boolean;
  deadlineMs: number;
  nowMs: number;
  /** The time the student's computer says the answer was written. */
  clientSavedAt: unknown;
  /** When the server last heard from the open exam page before the deadline (undefined = unknown). */
  lastContactMs: number | undefined;
  /** Whether a closed attempt still takes late answers at all (lateSyncEligible: not terminated, within the window, written in time). */
  lateEligible: boolean;
}): IntakeDecision {
  const outage = outageEvidence(i.lastContactMs, i.deadlineMs);
  if (i.closed) return outage && i.lateEligible ? "late" : "closed";
  if (i.nowMs <= i.deadlineMs) return "save";
  const savedAt = parseSavedAt(i.clientSavedAt);
  return outage && savedAt !== undefined && savedAt <= i.deadlineMs ? "gap" : "timeup";
}
