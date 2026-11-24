import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Loader2, Radio, CalendarCheck, CalendarX, Infinity as InfinityIcon, ChartBarBig, Hourglass, CalendarDays, Pencil } from "lucide-react";
import { AdminShell } from "@/components/AdminShell";
import { api, getSwr } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { scheduleStatus, timelineRange, barGeometry, upNext, distanceUnit, type ScheduleStatus } from "@/lib/schedule";
import type { Exam } from "@shared/types";
import { clsx } from "clsx";
import { ContentSkeleton } from "@/components/Skeletons";

interface Item { exam: Exam; questionCount: number; attemptCount: number; }
type Patch = { availableFrom?: string | null; availableUntil?: string | null };

const STATUSES: ScheduleStatus[] = ["open", "scheduled", "closed", "always"];
const META: Record<ScheduleStatus, { label: string; hint: string; icon: typeof Radio; tag: string; bar: string }> = {
  open: {
    label: "asch.openNow", hint: "asch.hintOpen", icon: Radio,
    tag: "border-brand-500/60 bg-brand-500/10 text-brand-400",
    bar: "border border-brand-500 bg-[var(--color-brand-600)]",
  },
  scheduled: {
    label: "asch.scheduled", hint: "asch.hintScheduled", icon: CalendarCheck,
    tag: "border-[var(--border-strong)] text-[var(--fg)]",
    bar: "border border-brand-500 bg-transparent",
  },
  closed: {
    label: "asch.closed", hint: "asch.hintClosed", icon: CalendarX,
    tag: "border-transparent bg-[var(--card-2)] text-[var(--muted)]",
    bar: "border border-transparent bg-[var(--border-strong)]",
  },
  always: {
    label: "asch.alwaysOpen", hint: "asch.hintAlways", icon: InfinityIcon,
    tag: "border-transparent bg-[var(--card-2)] text-[var(--muted)]",
    bar: "border border-[var(--border-strong)] bg-[var(--card-2)]",
  },
};

function toLocalInput(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
const fmtWhen = (ms: number | string) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });

export function AdminScheduler() {
  const t = useT();
  const navigate = useNavigate();
  const [items, setItems] = useState<Item[] | null>(null);
  const [filter, setFilter] = useState<ScheduleStatus | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [errorId, setErrorId] = useState<string | null>(null);
  const [saves, setSaves] = useState(0);          // saves in flight
  const [justSaved, setJustSaved] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const itemsRef = useRef<Item[] | null>(null);
  itemsRef.current = items;

  // Only published exams are scheduled here; drafts live in the Examinations panel.
  useEffect(() => {
    getSwr<{ items: Item[] }>("/admin/exams", (d) => setItems(d.items.filter((i) => i.exam.status === "published"))).catch(() => setItems([]));
  }, []);
  // Statuses change as time passes (an exam opens, a window ends), so look at the clock once a minute.
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(id); }, []);

  const update = async (examId: string, patch: Patch) => {
    const before = itemsRef.current?.find((it) => it.exam.id === examId)?.exam;
    const undo: Patch = {};
    if (before) for (const k of Object.keys(patch) as (keyof Patch)[]) undo[k] = before[k] ?? null;
    setItems((cur) => (cur ?? []).map((it) => (it.exam.id === examId ? { ...it, exam: { ...it.exam, ...patch } } : it)));
    setSavingId(examId); setSaves((n) => n + 1); setJustSaved(false);
    setErrorId((e) => (e === examId ? null : e));
    try {
      await api.patch(`/admin/exams/${examId}`, patch);
      setJustSaved(true);
    } catch {
      // roll back just this exam's fields, so the page never shows a window the server doesn't have
      setItems((cur) => (cur ?? []).map((it) => (it.exam.id === examId ? { ...it, exam: { ...it.exam, ...undo } } : it)));
      setErrorId(examId);
    } finally {
      setSavingId((s) => (s === examId ? null : s));
      setSaves((n) => n - 1);
    }
  };

  const range = useMemo(() => timelineRange(now), [now]);
  const rows = useMemo(() => (items ?? []).map((it) => ({ ...it, status: scheduleStatus(it.exam.availableFrom, it.exam.availableUntil, now) })), [items, now]);
  const count = (s: ScheduleStatus) => rows.filter((r) => r.status === s).length;
  const shown = filter ? rows.filter((r) => r.status === filter) : rows;
  const events = useMemo(() => upNext((items ?? []).map((i) => i.exam), now), [items, now]);
  const nowFrac = (now - range.start) / (range.end - range.start);
  const monthName = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short" });
  const rangeLabel = `${new Date(range.start).toLocaleDateString(undefined, { month: "short", year: "numeric" })} – ${new Date(range.end - 1).toLocaleDateString(undefined, { month: "short", year: "numeric" })}`;
  const away = (at: number) => { const { value, unit } = distanceUnit(at - now); return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(value, unit); };

  const statusText = saves > 0
    ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {t("aset.saving")}</span>
    : justSaved ? <span className="text-emerald-400">{t("aset.savedJustNow")}</span>
    : t("aset.autosaveNote");

  return (
    <AdminShell wide>
      <div className="fade-in @container w-full max-w-[1400px]">
        {/* ── Header ── */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--muted)]">Oriole · Exams</p>
            <h1 className="mt-1 text-[22px] font-medium tracking-tight">{t("asch.title")}</h1>
            <p className="mt-0.5 max-w-xl text-[12.5px] text-[var(--muted)]">{t("asch.helper")}</p>
          </div>
          {items && <span aria-live="polite" className="text-xs text-[var(--muted)]">{statusText}</span>}
        </div>

        {!items ? <div className="mt-5"><ContentSkeleton variant="list" /></div> : (
          <div className="mt-5 grid grid-cols-12 gap-3">

            {/* ── Status tiles (they filter the list below) ── */}
            {STATUSES.map((s) => {
              const M = META[s];
              const active = filter === s;
              return (
                <button
                  key={s} type="button" aria-pressed={active} onClick={() => setFilter(active ? null : s)}
                  className={clsx("card !shadow-none col-span-6 px-4 py-3.5 text-start transition-colors @min-[1100px]:col-span-3", active ? "!border-brand-500" : "hover:bg-brand-500/5")}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-[var(--muted)]">{t(M.label)}</span>
                    <M.icon className="h-[15px] w-[15px] shrink-0 text-brand-400" />
                  </span>
                  <span className="mt-2 block text-[32px] font-medium leading-none tabular-nums">{count(s)}</span>
                  <span className="mt-1.5 block truncate text-xs text-[var(--muted)]">{t(M.hint)}</span>
                </button>
              );
            })}

            {/* ── Availability windows (timeline) ── */}
            <Tile className="col-span-12 @min-[1100px]:col-span-8" icon={<ChartBarBig />} title={t("asch.tileWindows")}
              aside={<span className="text-xs font-normal normal-case tracking-normal text-[var(--muted)] tabular-nums">{rangeLabel}</span>}>
              {rows.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{t("asch.none")}</p>
              ) : (
                <div className="overflow-x-auto">
                  <div className="min-w-[520px]">
                    {/* month ticks */}
                    <div className="flex">
                      <div className="w-[150px] shrink-0" />
                      <div className="relative h-5 flex-1">
                        {range.months.map((m) => (
                          <span key={m.at} className="absolute top-0 text-[10px] font-medium uppercase tracking-wide text-[var(--muted)]" style={{ insetInlineStart: `${m.frac * 100}%` }}>{monthName(m.at)}</span>
                        ))}
                      </div>
                    </div>
                    {/* rows */}
                    <div className="relative max-h-[420px] overflow-y-auto">
                      <div aria-hidden className="pointer-events-none absolute inset-y-0 end-0 start-[150px]">
                        {range.months.map((m) => <span key={m.at} className="absolute inset-y-0 w-px bg-[var(--border)]" style={{ insetInlineStart: `${m.frac * 100}%` }} />)}
                        {nowFrac >= 0 && nowFrac <= 1 && <span className="absolute inset-y-0 w-px bg-[var(--muted)]" style={{ insetInlineStart: `${nowFrac * 100}%` }} />}
                      </div>
                      {rows.map((r) => {
                        const g = barGeometry(r.exam.availableFrom, r.exam.availableUntil, range);
                        const tip = `${r.exam.title}: ${r.exam.availableFrom ? fmtWhen(r.exam.availableFrom) : "—"} → ${r.exam.availableUntil ? fmtWhen(r.exam.availableUntil) : "—"}`;
                        return (
                          <div key={r.exam.id} className="flex h-7 items-center">
                            <div className="w-[150px] shrink-0 truncate pe-3 text-xs text-[var(--muted)]" title={r.exam.title}>{r.exam.title}</div>
                            <div className="relative h-full flex-1">
                              <div
                                title={tip}
                                className={clsx("absolute top-1/2 h-3 min-w-[6px] -translate-y-1/2 rounded-full", META[r.status].bar)}
                                style={g.pinRight ? { insetInlineEnd: 0, width: 6 } : { insetInlineStart: `${g.left * 100}%`, width: `${g.width * 100}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {/* today label */}
                    <div className="flex">
                      <div className="w-[150px] shrink-0" />
                      <div className="relative h-5 flex-1">
                        {nowFrac >= 0 && nowFrac <= 1 && (
                          <span className="absolute top-1 -translate-x-1/2 text-[10px] font-medium text-[var(--fg)] rtl:translate-x-1/2" style={{ insetInlineStart: `${nowFrac * 100}%` }}>{t("asch.today")}</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--muted)]">
                {STATUSES.map((s) => (
                  <span key={s} className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span className={clsx("h-2.5 w-5 rounded-full", META[s].bar)} /> {t(META[s].label)}
                  </span>
                ))}
                <span>{t("asch.edgeNote")}</span>
              </div>
            </Tile>

            {/* ── Up next ── */}
            <Tile className="col-span-12 @min-[1100px]:col-span-4" icon={<Hourglass />} title={t("asch.tileUpNext")}>
              {events.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{t("asch.upNextEmpty")}</p>
              ) : (
                <ul>
                  {events.map((e, i) => (
                    <li key={`${e.examId}-${e.kind}`} className={clsx("flex items-start justify-between gap-3 py-2.5", i > 0 && "border-t border-[var(--border)]")}>
                      <div className="min-w-0">
                        <span className={clsx("inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium", e.kind === "opens" ? "border-[var(--border-strong)] text-[var(--fg)]" : "border-transparent bg-[var(--card-2)] text-[var(--muted)]")}>
                          {t(e.kind === "opens" ? "asch.opens" : "asch.closes")}
                        </span>
                        <div className="mt-1 truncate text-[13px] font-medium">{e.title}</div>
                        <div className="text-xs text-[var(--muted)]">{fmtWhen(e.at)}</div>
                      </div>
                      <span className="shrink-0 whitespace-nowrap pt-0.5 text-xs text-[var(--muted)]">{away(e.at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Tile>

            {/* ── Exam list ── */}
            <Tile className="col-span-12" icon={<CalendarDays />} title={`${filter ? t(META[filter].label) : t("aex.bAllExams")} · ${shown.length}`}
              aside={filter ? <button onClick={() => setFilter(null)} className="btn btn-ghost h-7 !px-2 text-xs normal-case tracking-normal">{t("asch.showAll")}</button> : undefined}>
              {rows.length === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--muted)]">{t("asch.none")}</p>
              ) : shown.length === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--muted)]">{t("asch.noneInState")}</p>
              ) : (
                <div>
                  {shown.map((r, i) => {
                    const M = META[r.status];
                    const { exam } = r;
                    return (
                      <div key={exam.id} className={clsx("flex flex-wrap items-center gap-x-4 gap-y-3 py-3", i > 0 && "border-t border-[var(--border)]")}>
                        <div className="min-w-0 flex-[1_1_200px]">
                          <p className="truncate text-sm font-medium">{exam.title}</p>
                          <p className="text-xs text-[var(--muted)]">{exam.code || t("acls.noCode")} · {exam.durationMinutes} min</p>
                        </div>
                        <div className="w-[104px] shrink-0">
                          <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", M.tag)}>
                            <M.icon className="h-3 w-3" /> {t(M.label)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-end gap-3">
                          <label className="text-xs text-[var(--muted)]">
                            <span className="mb-1 block font-medium">{t("asch.opens")}</span>
                            <input type="datetime-local" className="input h-8 w-[200px] max-w-full text-[13px]" value={toLocalInput(exam.availableFrom)}
                              onChange={(e) => update(exam.id, { availableFrom: fromLocalInput(e.target.value) })} />
                          </label>
                          <label className="text-xs text-[var(--muted)]">
                            <span className="mb-1 block font-medium">{t("asch.closes")}</span>
                            <input type="datetime-local" className="input h-8 w-[200px] max-w-full text-[13px]" value={toLocalInput(exam.availableUntil)}
                              onChange={(e) => update(exam.id, { availableUntil: fromLocalInput(e.target.value) })} />
                          </label>
                        </div>
                        <div className="ms-auto flex items-center gap-3">
                          <span className="text-xs">
                            {savingId === exam.id ? <span className="text-[var(--muted)]">{t("asch.saving")}</span>
                              : errorId === exam.id ? <span className="text-rose-400">{t("asch.saveFailed")}</span> : ""}
                          </span>
                          <button onClick={() => navigate(`/admin/exams/${exam.id}`)} title={t("asch.editExam")} className="btn btn-outline h-8 !px-3 text-xs">
                            <Pencil className="h-3.5 w-3.5" /> {t("asch.edit")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Tile>
          </div>
        )}
      </div>
    </AdminShell>
  );
}

/** A bento tile: an uppercase title with a small accent icon, optional controls on the right. */
function Tile({ icon, title, aside, children, className }: { icon: ReactNode; title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx("card !shadow-none flex flex-col gap-3 px-[18px] py-4", className)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.06em] text-[var(--muted)]">
          <span className="inline-flex h-[15px] w-[15px] items-center justify-center text-brand-400 [&>svg]:h-[15px] [&>svg]:w-[15px]">{icon}</span>
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}
