// The moment a student set an answer, as a number that only ever goes up. Both ways an answer is saved (the live save and the
// backup copy in the browser) are given the SAME number for the same answer, and the server uses it to ignore an older copy that
// arrives after a newer one (see server/answerOrder.ts). It never goes backwards, even if the computer's clock is set back.
let last = 0;

export function answerStamp(): number {
  last = Math.max(Date.now(), last + 1);
  return last;
}

/** Makes later stamps come after one that already exists (e.g. an answer recovered from the previous visit to the exam). */
export function seedAnswerStamp(existing: number): void {
  if (Number.isFinite(existing) && existing > last) last = existing;
}
