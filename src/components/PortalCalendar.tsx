import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { FOREST, CREAM, CARROT, KIWI, INK, SHADOW } from "@/lib/portalPalette";
import type { ExamListItem } from "@shared/types";

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
const startIso = (it: ExamListItem): string | null => it.registration.scheduledStart || it.exam.availableFrom || null;
const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** The portal's small month calendar (weeks start on Monday). Days with an exam get a dot; today is a forest-green circle.
 *  A kiwi bar across the top holds the month and the arrows. Shared by the dashboard and the exams hub. */
export function PortalCalendar({ exams, todayCount }: { exams: ExamListItem[]; todayCount: number }) {
  const today = new Date();
  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));

  const byDay = useMemo(() => {
    const map = new Map<string, ExamListItem[]>();
    for (const it of exams) {
      const iso = startIso(it);
      if (!iso) continue;
      const k = key(new Date(iso));
      map.set(k, [...(map.get(k) ?? []), it]);
    }
    return map;
  }, [exams]);

  const cells = useMemo(() => {
    const first = new Date(cursor.getFullYear(), cursor.getMonth(), 1);
    const lead = (first.getDay() + 6) % 7; // days of the previous month shown before the 1st
    const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate();
    const total = Math.ceil((lead + daysInMonth) / 7) * 7;
    const gridStart = new Date(first); gridStart.setDate(1 - lead);
    return Array.from({ length: total }, (_, i) => { const d = new Date(gridStart); d.setDate(gridStart.getDate() + i); return d; });
  }, [cursor]);

  return (
    <div className="rounded-[24px] p-5" style={{ background: "var(--card)", border: "1px solid var(--border)", boxShadow: SHADOW }}>
      {/* The month bar runs edge to edge across the top of the card (the negative margins cancel the card's 20px padding and
          its 1px border). Dark ink on it, since forest green alone is too faint on kiwi. */}
      <div className="-mx-[21px] -mt-[21px] flex items-center justify-between rounded-t-[24px] px-[21px] py-4" style={{ background: KIWI }}>
        <h2 className="text-[17px] font-extrabold" style={{ color: INK }}>{cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h2>
        <div className="flex items-center gap-1">
          <button onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))} aria-label="Previous month"
            className="flex h-7 w-7 items-center justify-center rounded-full transition hover:bg-black/10" style={{ color: INK }}><ChevronLeft className="h-4 w-4" /></button>
          <button onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))} aria-label="Next month"
            className="flex h-7 w-7 items-center justify-center rounded-full transition hover:bg-black/10" style={{ color: INK }}><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-7 text-center text-[11px] font-semibold" style={{ color: "var(--muted)" }}>
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((w) => <div key={w}>{w}</div>)}
      </div>
      <div className="mt-2 grid grid-cols-7 gap-y-1">
        {cells.map((d, i) => {
          const inMonth = d.getMonth() === cursor.getMonth();
          const isToday = sameDay(d, today);
          const list = byDay.get(key(d));
          return (
            <Link key={i} to={list?.[0] ? `/exams/${list[0].registration.id}/checkin` : "/calendar"} className="flex flex-col items-center transition-opacity hover:opacity-70">
              <span className="flex h-8 w-8 items-center justify-center rounded-full text-[12px] font-semibold"
                style={{ background: isToday ? FOREST : "transparent", color: isToday ? CREAM : inMonth ? "var(--fg)" : "color-mix(in oklch, var(--muted) 45%, transparent)" }}>
                {d.getDate()}
              </span>
              <span className="mt-0.5 h-1 w-1 rounded-full" style={{ background: list && inMonth ? CARROT : "transparent" }} />
            </Link>
          );
        })}
      </div>
      <div className="mt-3 flex items-center justify-between border-t pt-3" style={{ borderColor: "var(--border)" }}>
        <span className="flex items-center gap-2 text-[11px] font-semibold" style={{ color: "var(--fg)" }}>
          <span className="h-2.5 w-2.5 rounded-full" style={{ background: CARROT }} /> {todayCount} event{todayCount === 1 ? "" : "s"} today
        </span>
        <Link to="/calendar" className="inline-flex items-center gap-1 text-[11px] font-semibold hover:opacity-70" style={{ color: "var(--fg)" }}>View Calendar <ArrowRight className="h-3 w-3" /></Link>
      </div>
    </div>
  );
}
