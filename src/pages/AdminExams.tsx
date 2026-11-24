import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  Plus, FileText, Loader2, Trash2, AlertTriangle, Bell, ArrowUpRight, BookOpen, GraduationCap, CalendarCheck,
  ClipboardList, Library, CalendarDays, ChartPie, Users, ChartBarBig,
} from "lucide-react";
import { AdminShell } from "@/components/AdminShell";
import { SegmentDonut } from "@/components/Charts";
import { api, getSwr } from "@/lib/api";
import { useT, type TFn } from "@/lib/i18n";
import type { Exam } from "@shared/types";
import { ContentSkeleton } from "@/components/Skeletons";
import { clsx } from "clsx";

type ExamState = "draft" | "scheduled" | "live" | "grading" | "closed";
interface ExamRow {
  id: string; title: string; code: string; status: string; className: string | null;
  scheduledStart: string | null; durationMinutes: number; marks: number; questionCount: number; type: string;
  subject: string | null; coverImage: string | null;
  students: number; pattern: ("mcq" | "written" | "viva")[]; state: ExamState;
}
interface Overview {
  cards: { totalExams: number; totalStudents: number; certified: number; upcoming: number; reviewPct: number; pendingReviews: number };
  totalEnroll: number;
  questionPattern: { mcq: number; written: number; viva: number };
  exams: ExamRow[];
  enrollBySubject: { subject: string; count: number; pct: number; other?: boolean }[];
  subjectAvg: { subject: string; score: number | null; count: number }[];
  passMark: number;
}

// Shades of the school's accent colour, used only for lines, marks and thin bars (never as a big fill).
const A300 = "color-mix(in oklch, var(--color-brand-500) 55%, white)";
const A500 = "var(--color-brand-500)";
const A600 = "var(--color-brand-600)";
const A700 = "color-mix(in oklch, var(--color-brand-500) 60%, black)";
const NEUTRAL = "var(--muted)";
const ENROLL_COLORS = [A500, A300, A700, NEUTRAL];
const PINK = "#fe3bed";

const fmtDur = (m: number, t: TFn) => (m >= 60 ? t(m >= 120 ? "aex.durHrs" : "aex.durHr", { n: Math.round((m / 60) * 10) / 10 }) : t("aex.durMin", { m }));
const fmtWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** "in 3 days", "tomorrow", "in 5 hours" — in the visitor's own language. */
function relativeFromNow(iso: string): string {
  const ms = Date.parse(iso) - Date.now();
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  const hours = ms / 3_600_000;
  if (hours < 1) return rtf.format(Math.max(1, Math.round(ms / 60_000)), "minute");
  if (hours < 24) return rtf.format(Math.round(hours), "hour");
  return rtf.format(Math.round(hours / 24), "day");
}

const STATE_LABEL: Record<ExamState, string> = {
  live: "aex.sLive", grading: "aex.sGrading", scheduled: "aex.sScheduled", draft: "aex.statusDraft", closed: "aex.sClosed",
};
const TAG_STYLE: Record<ExamState, string> = {
  live: "border-brand-500/60 bg-brand-500/10 text-brand-400",
  grading: "border-[var(--border-strong)] text-[var(--fg)]",
  scheduled: "border-transparent bg-[var(--card-2)] text-[var(--muted)]",
  draft: "border-transparent bg-[var(--card-2)] text-[var(--muted)]",
  closed: "border-transparent bg-[var(--card-2)] text-[var(--muted)]",
};
const PATTERN_KEY = { mcq: "aex.mcq", written: "aex.written", viva: "aex.viva" } as const;

// Tile widths follow the width of the page's own area: 12 columns from 1100px, halves from 640px.
const SPAN = {
  stat: "col-span-6 @min-[1100px]:col-span-3",
  exams: "col-span-12 @min-[1100px]:col-span-8 @min-[1100px]:row-span-2",
  side: "col-span-12 @min-[640px]:col-span-6 @min-[1100px]:col-span-4",
  half: "col-span-12 @min-[1100px]:col-span-6",
};

export function AdminExams() {
  const t = useT();
  const navigate = useNavigate();
  const [data, setData] = useState<Overview | null>(null);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<ExamRow | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = () => getSwr<Overview>("/admin/exams-overview", setData).catch(() => setData(null));
  useEffect(() => { load(); }, []);

  const create = async () => {
    setCreating(true);
    try { const { exam } = await api.post<{ exam: Exam }>("/admin/exams", {}); navigate(`/admin/exams/${exam.id}`); }
    finally { setCreating(false); }
  };

  const remove = async () => {
    if (!confirm) return;
    setDeleting(true);
    try { await api.del(`/admin/exams/${confirm.id}`); setConfirm(null); load(); }
    finally { setDeleting(false); }
  };

  /* Scheduled exams first (latest start first), then the unscheduled ones — the first eight. */
  const rows = useMemo(() => {
    if (!data) return [];
    return [...data.exams]
      .sort((a, b) => {
        if (a.scheduledStart && b.scheduledStart) return b.scheduledStart.localeCompare(a.scheduledStart);
        if (a.scheduledStart) return -1;
        if (b.scheduledStart) return 1;
        return 0;
      })
      .slice(0, 8);
  }, [data]);

  /* The published exam that opens soonest, for the Scheduler tile and the "Upcoming" sub-line. */
  const nextExam = useMemo(() => {
    if (!data) return null;
    const now = Date.now();
    return data.exams
      .filter((e) => e.status === "published" && e.scheduledStart && Date.parse(e.scheduledStart) > now)
      .sort((a, b) => a.scheduledStart!.localeCompare(b.scheduledStart!))[0] ?? null;
  }, [data]);

  const addButton = (
    <button onClick={create} disabled={creating} className="btn btn-outline h-9 !border-brand-500 !px-3.5 !text-brand-400 disabled:opacity-60">
      {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {t("aex.addNew")}
    </button>
  );

  return (
    <AdminShell wide>
      <div className="fade-in @container w-full max-w-[1400px]">

        {/* ── Header ── */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--muted)]">Oriole · Exams</p>
            <h1 className="mt-1 text-[22px] font-medium tracking-tight">{t("aex.title")}</h1>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
              {new Date().toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={() => navigate("/admin/inbox")} title={t("aset.tileNotifications")} aria-label={t("aset.tileNotifications")} className="btn btn-outline h-9 w-9 !p-0">
              <Bell className="h-4 w-4" />
            </button>
            {addButton}
          </div>
        </div>

        {!data ? (
          <div className="mt-5"><ContentSkeleton variant="cards" /></div>
        ) : (
          <div className="mt-5 grid grid-cols-12 gap-3">

            {/* ── Stat tiles ── */}
            <StatTile className={SPAN.stat} icon={<BookOpen />} label={t("aex.statTotalExams")} value={data.cards.totalExams}
              sub={data.cards.totalExams > 0 && data.exams.some((e) => e.state === "draft") ? t("aex.bDrafts", { n: data.exams.filter((e) => e.state === "draft").length }) : t("aex.examinations")} />
            <StatTile className={SPAN.stat} icon={<GraduationCap />} label={t("anav.students")} value={data.cards.totalStudents} sub={t("aex.certifiedN", { n: data.cards.certified })} />
            <StatTile className={SPAN.stat} icon={<CalendarCheck />} label={t("aex.bStatUpcoming")} value={data.cards.upcoming}
              sub={nextExam?.scheduledStart ? t("aex.bNextWhen", { when: relativeFromNow(nextExam.scheduledStart) }) : t("aex.scheduledSub")} />
            <StatTile className={SPAN.stat} icon={<ClipboardList />} label={t("aex.bStatReview")} value={`${data.cards.reviewPct}%`}
              sub={data.cards.pendingReviews > 0 ? t("aex.bScripts", { n: data.cards.pendingReviews }) : t("aex.bOfSubmissions")} />

            {/* ── All exams ── */}
            <Tile className={SPAN.exams} icon={<Library />} title={t("aex.bAllExams")}
              aside={(
                <button onClick={() => navigate("/admin/exams-library")} className="btn btn-ghost h-7 !gap-1 !px-2 text-xs normal-case tracking-normal">
                  {t("aex.viewAll")} <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}>
              {rows.length === 0 ? (
                <div className="rounded-lg bg-[var(--card-2)] p-5">
                  <FileText className="h-6 w-6 text-[var(--muted)]" />
                  <p className="mt-2 text-sm font-medium">{t("aex.noExams")}</p>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">{t("aex.bNoExamsHelp")}</p>
                  <div className="mt-3">{addButton}</div>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-[13px]">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-xs text-[var(--muted)]">
                        <th className="py-2 pe-3 text-start font-medium">{t("aex.bColExam")}</th>
                        <th className="hidden px-3 py-2 text-start font-medium @min-[640px]:table-cell">{t("aex.bColDate")}</th>
                        <th className="px-3 py-2 text-end font-medium">{t("anav.students")}</th>
                        <th className="px-3 py-2 text-start font-medium">{t("aex.bColStatus")}</th>
                        <th className="w-8 py-2 ps-3"><span className="sr-only">{t("aex.delete")}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((e) => (
                        <tr key={e.id} onClick={() => navigate(`/admin/exams/${e.id}`)} className="group cursor-pointer border-b border-[var(--border)] last:border-0 hover:bg-[var(--card-2)]">
                          <td className="py-2.5 pe-3">
                            <button onClick={(ev) => { ev.stopPropagation(); navigate(`/admin/exams/${e.id}`); }} aria-label={`${t("aex.bOpenExam")}: ${e.title || t("aex.untitled")}`} className="text-start font-medium hover:underline">
                              {e.title || t("aex.untitled")}
                            </button>
                            <div className="text-xs text-[var(--muted)]">
                              {[e.subject || e.code, e.pattern.map((p) => t(PATTERN_KEY[p])).join(" + ")].filter(Boolean).join(" · ") || "—"}
                            </div>
                            {/* On narrow screens the Date column is hidden, so the date sits under the name. */}
                            <div className="text-xs text-[var(--muted)] @min-[640px]:hidden">{e.scheduledStart ? fmtWhen(e.scheduledStart) : "—"}</div>
                          </td>
                          <td className="hidden whitespace-nowrap px-3 py-2.5 text-[var(--muted)] @min-[640px]:table-cell">{e.scheduledStart ? fmtWhen(e.scheduledStart) : "—"}</td>
                          <td className="px-3 py-2.5 text-end tabular-nums">{e.students}</td>
                          <td className="px-3 py-2.5"><Tag state={e.state} label={t(STATE_LABEL[e.state])} /></td>
                          <td className="py-2.5 ps-3 text-end">
                            <button onClick={(ev) => { ev.stopPropagation(); setConfirm(e); }} title={t("aex.deleteTitle")} aria-label={`${t("aex.delete")}: ${e.title || t("aex.untitled")}`}
                              className="inline-grid h-7 w-7 place-items-center rounded-md text-[var(--muted)] opacity-0 transition hover:bg-[var(--card)] hover:text-rose-400 focus-visible:opacity-100 group-hover:opacity-100">
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Tile>

            {/* ── Scheduler ── */}
            <Tile className={SPAN.side} icon={<CalendarDays />} title={t("anav.scheduler")}>
              {nextExam?.scheduledStart ? (
                <div>
                  <div className="text-[15px] font-medium leading-snug">{nextExam.title || t("aex.untitled")}</div>
                  <div className="mt-1 text-xs text-[var(--muted)]">
                    {t("aex.bOpens", { when: fmtWhen(nextExam.scheduledStart), dur: fmtDur(nextExam.durationMinutes, t), n: nextExam.students })}
                  </div>
                </div>
              ) : (
                <div>
                  <div className="text-[15px] font-medium">{t("aex.bNothing")}</div>
                  <div className="mt-1 text-xs text-[var(--muted)]">{t("aex.schedHint")}</div>
                </div>
              )}
              <button onClick={() => navigate("/admin/scheduler")} className="btn btn-outline mt-auto h-9 self-start">
                <CalendarDays className="h-4 w-4" /> {t("acal.openScheduler")}
              </button>
            </Tile>

            {/* ── Question pattern ── */}
            <Tile className={SPAN.side} icon={<ChartPie />} title={t("aex.questionPattern")}>
              <div className="flex items-center gap-5">
                <SegmentDonut size={84} thickness={9}
                  segments={[
                    { value: data.questionPattern.mcq, color: A500 },
                    { value: data.questionPattern.written, color: A300 },
                    { value: data.questionPattern.viva, color: NEUTRAL },
                  ]}
                  centerTop={t("aex.mcq")} centerMain={`${data.questionPattern.mcq}%`} />
                <div className="flex flex-1 flex-col gap-2 text-xs">
                  {([["mcq", A500], ["written", A300], ["viva", NEUTRAL]] as const).map(([k, c]) => (
                    <div key={k} className="flex items-center gap-2.5">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c }} />
                      <span className="flex-1 text-[var(--muted)]">{t(PATTERN_KEY[k])}</span>
                      <span className="font-medium tabular-nums">{data.questionPattern[k]}%</span>
                    </div>
                  ))}
                </div>
              </div>
            </Tile>

            {/* ── Enrolment by subject ── */}
            <Tile className={SPAN.half} icon={<Users />} title={t("aex.bEnrolBySubject")}
              aside={<span className="text-xs font-normal normal-case tracking-normal text-[var(--muted)] tabular-nums">{t("aex.bEnrolled", { n: data.totalEnroll })}</span>}>
              {data.enrollBySubject.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{t("aex.noEnrolments")}</p>
              ) : (
                <>
                  <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full">
                    {data.enrollBySubject.map((s, i) => (
                      <span key={`${s.subject}-${i}`} title={`${s.other ? t("aex.bOther") : s.subject}: ${s.count}`}
                        style={{ flex: s.count, background: s.other ? "var(--border-strong)" : ENROLL_COLORS[i % ENROLL_COLORS.length] }} />
                    ))}
                  </div>
                  <div className="grid gap-x-4 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))" }}>
                    {data.enrollBySubject.map((s, i) => (
                      <div key={`${s.subject}-${i}`} className="flex min-w-0 items-center gap-2 text-xs">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.other ? "var(--border-strong)" : ENROLL_COLORS[i % ENROLL_COLORS.length] }} />
                        <span className="truncate text-[var(--muted)]">{s.other ? t("aex.bOther") : s.subject}</span>
                        <span className="ms-auto font-medium tabular-nums">{s.count}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </Tile>

            {/* ── Average score by subject ── */}
            <Tile className={SPAN.half} icon={<ChartBarBig />} title={t("aex.bAvgBySubject")}
              aside={(
                <button onClick={() => navigate("/admin/analytics")} aria-label={t("aex.bAvgBySubject")} className="btn btn-ghost h-7 !px-1.5 text-[var(--muted)]">
                  <ArrowUpRight className="h-4 w-4" />
                </button>
              )}>
              {data.subjectAvg.length === 0 ? (
                <p className="text-sm text-[var(--muted)]">{t("aex.bNoScores")}</p>
              ) : (
                <>
                  <div className="space-y-2.5">
                    {data.subjectAvg.map((s) => (
                      <div key={s.subject} className="flex items-center gap-3 text-xs">
                        <span className="w-[90px] shrink-0 truncate text-[var(--muted)]" title={s.subject}>{s.subject}</span>
                        <div className="relative h-2 flex-1 rounded-full bg-[var(--card-2)]">
                          <div className="h-full rounded-full" style={{ width: `${s.score ?? 0}%`, background: A600 }} />
                          <span aria-hidden className="absolute -top-0.5 h-3 w-px bg-[var(--muted)]" style={{ insetInlineStart: `${data.passMark}%` }} />
                        </div>
                        <span className="w-9 shrink-0 text-end font-medium tabular-nums">{s.score === null ? "—" : `${s.score}%`}</span>
                      </div>
                    ))}
                  </div>
                  <p className="text-[11px] text-[var(--muted)]">{t("aex.bPassNote", { n: data.passMark })}</p>
                </>
              )}
            </Tile>
          </div>
        )}
      </div>

      {/* ── Delete confirmation ── */}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--border-strong)] bg-[var(--card)] p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-full" style={{ background: `${PINK}20` }}>
                <AlertTriangle className="h-5 w-5" style={{ color: PINK }} />
              </div>
              <h2 className="text-lg font-bold">{t("aex.deleteTitle")}</h2>
            </div>
            <p className="mt-3 text-sm text-[var(--muted)]">
              {t("aex.deleteWarn", { title: confirm.title, n: confirm.questionCount })}
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button onClick={() => setConfirm(null)} disabled={deleting} className="rounded-lg px-3 py-2 text-sm font-medium text-[var(--muted)] hover:text-[var(--fg)]">
                {t("aex.cancel")}
              </button>
              <button onClick={remove} disabled={deleting} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ background: PINK }}>
                {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                {t("aex.delete")}
              </button>
            </div>
          </div>
        </div>
      )}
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

function StatTile({ icon, label, value, sub, className }: { icon: ReactNode; label: string; value: ReactNode; sub: string; className?: string }) {
  return (
    <section className={clsx("card !shadow-none px-4 py-3.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-[var(--muted)]">{label}</span>
        <span className="text-brand-400 [&>svg]:h-[15px] [&>svg]:w-[15px]">{icon}</span>
      </div>
      <div className="mt-2 text-[32px] font-medium leading-none tabular-nums">{value}</div>
      <div className="mt-1.5 truncate text-xs text-[var(--muted)]">{sub}</div>
    </section>
  );
}

function Tag({ state, label }: { state: ExamState; label: string }) {
  return <span className={clsx("inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium", TAG_STYLE[state])}>{label}</span>;
}
