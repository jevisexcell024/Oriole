// The rules behind the Scheduler page, kept free of React so they can be tested.

export type ScheduleStatus = "open" | "scheduled" | "closed" | "always";

const ms = (iso?: string | null): number | null => {
  if (!iso) return null;
  const n = Date.parse(iso);
  return Number.isNaN(n) ? null : n;
};

/** Neither date set → always open; opens later than now → scheduled; closed already → closed; otherwise open now
 *  (that includes an exam with no opening date and a closing date still ahead). */
export function scheduleStatus(from: string | null | undefined, until: string | null | undefined, now: number): ScheduleStatus {
  const f = ms(from), u = ms(until);
  if (f === null && u === null) return "always";
  if (f !== null && f > now) return "scheduled";
  if (u !== null && u < now) return "closed";
  return "open";
}

export interface TimelineRange {
  start: number; // the 1st of last month, 00:00 local
  end: number;   // the end of the month two months from now (exclusive)
  months: { at: number; frac: number }[]; // the first of each of the four months, as a fraction (0–1) along the range
}

/** Four months: last month, this month and the next two. */
export function timelineRange(nowMs: number): TimelineRange {
  const n = new Date(nowMs);
  const y = n.getFullYear(), m = n.getMonth();
  const start = new Date(y, m - 1, 1).getTime();
  const end = new Date(y, m + 3, 1).getTime();
  const span = end - start;
  const months = [-1, 0, 1, 2].map((k) => { const at = new Date(y, m + k, 1).getTime(); return { at, frac: (at - start) / span }; });
  return { start, end, months };
}

export interface BarGeometry {
  /** Where the bar starts and how long it is, as fractions of the range (0–1). */
  left: number;
  width: number;
  /** True when the whole window lies beyond the right edge: draw a sliver pinned to that edge. */
  pinRight: boolean;
}

/** A bar from opens to closes. No opening date starts at the left edge; no closing date (or one past the range) runs
 *  to the right edge; a window that ends before the range sits as a sliver on the left edge. */
export function barGeometry(from: string | null | undefined, until: string | null | undefined, range: TimelineRange): BarGeometry {
  const span = range.end - range.start;
  const clamp = (v: number) => Math.min(range.end, Math.max(range.start, v));
  const a = clamp(ms(from) ?? range.start);
  const b = clamp(ms(until) ?? range.end);
  const left = (a - range.start) / span;
  const width = Math.max(0, (b - a) / span);
  return { left, width, pinRight: left >= 1 };
}

export interface UpNextEvent { examId: string; title: string; kind: "opens" | "closes"; at: number }

/** The next few times an exam opens or closes after now, soonest first. */
export function upNext(exams: { id: string; title: string; availableFrom?: string | null; availableUntil?: string | null }[], now: number, limit = 4): UpNextEvent[] {
  const events: UpNextEvent[] = [];
  for (const e of exams) {
    const f = ms(e.availableFrom), u = ms(e.availableUntil);
    if (f !== null && f > now) events.push({ examId: e.id, title: e.title, kind: "opens", at: f });
    if (u !== null && u > now) events.push({ examId: e.id, title: e.title, kind: "closes", at: u });
  }
  return events.sort((x, y) => x.at - y.at || x.title.localeCompare(y.title)).slice(0, limit);
}

/** How far away a moment is, in the unit people think in: minutes, hours, days (up to ~2 months), then months. */
export function distanceUnit(diffMs: number): { value: number; unit: "minute" | "hour" | "day" | "month" } {
  const minutes = diffMs / 60_000;
  if (minutes < 60) return { value: Math.max(1, Math.round(minutes)), unit: "minute" };
  const hours = minutes / 60;
  if (hours < 24) return { value: Math.round(hours), unit: "hour" };
  const days = hours / 24;
  if (days < 60) return { value: Math.round(days), unit: "day" };
  return { value: Math.round(days / 30.44), unit: "month" };
}
