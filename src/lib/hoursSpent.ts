// Time a student spent on one exam attempt, for the dashboard's hours chart and totals.

interface AttemptTimes { startedAt: string; submittedAt?: string | null; durationMinutes: number }

/** How to show an amount of time: in minutes while it is under two hours ("6 min" says more than "0.1 Hrs"), in hours
 *  with one decimal after that. `scale` converts hours to the unit shown, for charting the same way. */
export function formatSpent(hours: number): { value: number; unit: "min" | "Hrs"; scale: number } {
  const h = Number.isFinite(hours) && hours > 0 ? hours : 0;
  return h < 2 ? { value: Math.round(h * 60), unit: "min", scale: 60 } : { value: Math.round(h * 10) / 10, unit: "Hrs", scale: 1 };
}

/** Hours spent on an attempt: from when it started to when it was handed in (or to now, if it is still open), but never
 *  more than the exam's own time limit. The cap matters for an attempt that was started and then abandoned: it stays "in
 *  progress" for days, and counting up to now would credit the student with dozens of hours on a one-hour exam. */
export function attemptHours(a: AttemptTimes, now: number): number {
  const start = new Date(a.startedAt).getTime();
  if (!Number.isFinite(start)) return 0;
  const handedIn = a.submittedAt ? new Date(a.submittedAt).getTime() : now;
  const limit = Number.isFinite(a.durationMinutes) && a.durationMinutes > 0 ? start + a.durationMinutes * 60_000 : Infinity;
  const end = Math.min(Number.isFinite(handedIn) ? handedIn : now, limit);
  return Math.max(0, (end - start) / 3_600_000);
}
