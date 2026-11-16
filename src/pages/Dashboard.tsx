import { Suspense, lazy, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  BookOpen, ArrowRight, ChevronRight, ChevronLeft, Play, TrendingUp, TrendingDown, Target, Flame, CalendarCheck, Award, GraduationCap, Timer, type LucideIcon,
} from "lucide-react";
import { Shell } from "@/components/Shell";
import { PortalCalendar } from "@/components/PortalCalendar";
import { PortalBanner, BannerButton } from "@/components/PortalBanner";
import { DEFAULT_THUMBNAIL } from "@/lib/illustrations";
import { Skeleton } from "@/components/ui";
import { useAuth } from "@/lib/auth";
import { attemptHours, formatSpent } from "@/lib/hoursSpent";
import { loadExams, loadSummary, peekExams, peekSummary, type MySummary } from "@/lib/myData";
import { FOREST, SUNSHINE, CREAM, CARROT, KIWI, INK, SHADOW, TILE, type TileKey } from "@/lib/portalPalette";
import { useT } from "@/lib/i18n";
import type { ExamListItem } from "@shared/types";
import { ContentSkeleton } from "@/components/Skeletons";

// ── Colours ── the student portal palette lives in @/lib/portalPalette; cards use the theme variables (.student-ui in index.css). ──
// The black card and its lime: the brand lime (it follows the school's brand colour), and a softer step of it for small text.
const BLACK = "#111110";
const LIME = "var(--color-brand-500)";
// Small text on the black card: the lime lightened towards white. Fading the lime into the black instead (what this was)
// turns it a dull olive that is hard to read.
const LIME_DIM = "color-mix(in oklch, var(--color-brand-500) 55%, white)";
const FG = "var(--fg)";
const DIM = "var(--muted)";
const BORDER = "var(--border)";
const CARD = "var(--card)";
const SURFACE = "var(--card-2)";
const TILE_CYCLE: TileKey[] = ["sun", "kiwi", "tomato", "carrot"];

// The chart (and the charting library with it) arrives after the rest of the page has already been drawn.
const HoursChart = lazy(() => import("@/components/HoursChart").then((m) => ({ default: m.HoursChart })));

// Made-up hours for the last seven days (oldest first), used only on localhost with ?demo=1 in the address.
const DEMO_HOURS: number[] | null =
  typeof window !== "undefined" && window.location.hostname === "localhost" && new URLSearchParams(window.location.search).get("demo") === "1"
    ? [8, 11, 6, 14, 10, 16, 13]
    : null;

function startIso(it: ExamListItem): string | null {
  return it.registration.scheduledStart || it.exam.availableFrom || null;
}
const sameCalendarDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
function greetingKeyFor(d: Date) {
  const h = d.getHours();
  return h < 12 ? "greeting.morning" : h < 18 ? "greeting.afternoon" : "greeting.evening";
}
/** "Today · 10:00 AM", "Tomorrow · 9:00 AM", or "Nov 18 · 9:00 AM". */
function whenLabel(d: Date) {
  const today = new Date();
  const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);
  const day = sameCalendarDay(d, today) ? "Today" : sameCalendarDay(d, tomorrow) ? "Tomorrow" : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${day} · ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}
function progressPct(it: ExamListItem, now: number) {
  const a = it.attempt;
  if (!a) return 0;
  if (a.status === "submitted") return 100;
  if (a.status === "in_progress") return Math.max(0, Math.min(100, Math.round(((now - new Date(a.startedAt).getTime()) / 60000 / a.durationMinutes) * 100)));
  return 0;
}
const openTo = (it: ExamListItem) => (it.attempt?.status === "submitted" ? `/attempts/${it.attempt.id}/result` : `/exams/${it.registration.id}/checkin`);

// Cards-per-page for the New Courses row: 1 below 640px, 3 at/above.
function useCardsPerPage() {
  const [n, setN] = useState(() => (typeof window !== "undefined" && window.innerWidth < 640 ? 1 : 3));
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const onChange = () => setN(mq.matches ? 3 : 1);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return n;
}

export function Dashboard() {
  const { user } = useAuth();
  const t = useT();
  // Coming back to the dashboard shows the last numbers straight away and refreshes them quietly, instead of a blank skeleton.
  const userId = user?.id;
  const [summary, setSummary] = useState<MySummary | null>(() => peekSummary(userId));
  const [exams, setExams] = useState<ExamListItem[] | null>(() => peekExams(userId));
  const [now, setNow] = useState(() => Date.now());
  const [coursePage, setCoursePage] = useState(0);

  useEffect(() => {
    if (!userId) return;
    let live = true;
    // The two requests are independent: the page appears as soon as the exam list is in, and the four numbers fill in
    // when theirs arrives (or stay as dashes if it fails, instead of holding the whole page back).
    loadExams(userId).then((items) => { if (live) setExams(items); }).catch(() => { if (live) setExams((prev) => prev ?? []); });
    loadSummary(userId).then((s) => { if (live) setSummary(s); }).catch(() => {});
    return () => { live = false; };
  }, [userId]);

  // The clock only matters while an exam is running (its progress bar and hours); otherwise nothing on the page changes with time.
  const hasActive = !!exams?.some((it) => it.attempt?.status === "in_progress");
  useEffect(() => {
    if (!hasActive) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [hasActive]);

  const loading = !exams;

  // ── New Courses: every published exam, a page at a time ──
  const courses = exams ?? [];
  const cardsPerPage = useCardsPerPage();
  const coursePageCount = Math.max(1, Math.ceil(courses.length / cardsPerPage));
  const clampedCoursePage = Math.min(coursePage, coursePageCount - 1);
  const visibleCourses = courses.slice(clampedCoursePage * cardsPerPage, clampedCoursePage * cardsPerPage + cardsPerPage);

  // ── Today's sessions (exams scheduled/available today) ──
  const todaysSessions = useMemo(() => {
    const today = new Date();
    return (exams ?? []).filter((it) => { const s = startIso(it); return s && sameCalendarDay(new Date(s), today); });
  }, [exams]);

  // ── Upcoming: scheduled/available exams from now on, nearest first ──
  const upcomingExams = useMemo(() => {
    const cutoff = Date.now() - 3_600_000; // include one just-started, still-relevant session
    return (exams ?? [])
      .filter((it) => { const s = startIso(it); return s && new Date(s).getTime() >= cutoff; })
      .sort((a, b) => startIso(a)!.localeCompare(startIso(b)!));
  }, [exams]);

  // ── Hours Activity: hours spent per day, from attempt timestamps ──
  const hoursActivity = useMemo(() => {
    const days: { day: string; hours: number; ts: number }[] = [];
    const today = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today); d.setDate(today.getDate() - i); d.setHours(0, 0, 0, 0);
      days.push({ day: d.toLocaleDateString(undefined, { weekday: "short" }), hours: 0, ts: d.getTime() });
    }
    for (const it of exams ?? []) {
      const a = it.attempt;
      if (!a) continue;
      const startDay = new Date(a.startedAt); startDay.setHours(0, 0, 0, 0);
      const bucket = days.find((d) => d.ts === startDay.getTime());
      if (bucket) bucket.hours += attemptHours(a, now);
    }
    // Local development only: open /dashboard?demo=1 to fill the chart with a made-up week, to see how it looks with activity.
    if (DEMO_HOURS) days.forEach((d, i) => { d.hours = DEMO_HOURS[i] ?? 0; });
    return days.map((d) => ({ ...d, hours: Math.round(d.hours * 100) / 100 }));
  }, [exams, now]);
  const weekTotalHours = useMemo(() => Math.round(hoursActivity.reduce((s, d) => s + d.hours, 0) * 100) / 100, [hoursActivity]);
  // Short stretches read better in minutes ("6 min") than as a fraction of an hour ("0.1 Hrs"); the chart uses the same unit.
  const spent = formatSpent(weekTotalHours);
  const chartData = useMemo(() => hoursActivity.map((d) => ({ day: d.day, hours: Math.round(d.hours * spent.scale * 10) / 10 })), [hoursActivity, spent.scale]);
  // Week-over-week change: left out when there is no earlier week to compare against.
  const weekOverWeekPct = useMemo(() => {
    if (!exams) return null;
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const thisWeekStart = today.getTime() - 6 * 86_400_000;
    const lastWeekStart = thisWeekStart - 7 * 86_400_000;
    let thisWeek = 0, lastWeek = 0;
    for (const it of exams) {
      const a = it.attempt; if (!a) continue;
      const start = new Date(a.startedAt).getTime();
      const hrs = attemptHours(a, now);
      if (start >= thisWeekStart) thisWeek += hrs;
      else if (start >= lastWeekStart) lastWeek += hrs;
    }
    if (lastWeek <= 0) return null;
    return Math.round(((thisWeek - lastWeek) / lastWeek) * 100);
  }, [exams, now]);

  // The banner's button: pick up the exam in progress, else go to the next one coming up, else to the list.
  const resume = (exams ?? []).find((it) => it.attempt?.status === "in_progress");
  const heroTarget = resume ? { to: `/exams/${resume.registration.id}/checkin`, label: "Continue exam" } : { to: "/exams", label: "My exams" };
  const heroLine = resume ? `You have an exam in progress: ${resume.exam.title}.`
    : !summary ? "Welcome back."
    : summary.pending > 0 ? `You have ${summary.pending} exam${summary.pending === 1 ? "" : "s"} to take.` : "You're all caught up. Nice work!";

  const firstName = user?.name?.split(" ")[0] ?? "";

  return (
    <Shell>
      <div className="fade-in">
        {loading ? (
          <ContentSkeleton variant="dashboard" className="mt-0" />
        ) : (
          <div className="grid grid-cols-1 gap-5 min-[1200px]:grid-cols-[1fr_330px]">
            <div className="min-w-0 space-y-5">
              {/* ── Banner ── */}
              <HeroBanner greeting={t(greetingKeyFor(new Date()))} name={firstName} line={heroLine} to={heroTarget.to} label={heroTarget.label} />

              {/* ── Performance + Hours Activity ── */}
              <div className="grid grid-cols-1 gap-4 min-[1024px]:grid-cols-[1fr_1.9fr]">
                <Panel>
                  <PanelTitle title="Performance" sub="Average score" />
                  <div className="mt-4 flex items-center justify-center">
                    <ProgressRing pct={summary ? summary.avgScore ?? 0 : null} />
                  </div>
                </Panel>

                {/* The one black card: black background, everything on it in the brand lime. */}
                <Panel dark>
                  <div className="flex items-start justify-between gap-3">
                    <PanelTitle title="Hours Activity" sub="Time spent in exams · last 7 days" dark />
                    {weekOverWeekPct !== null && (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] font-semibold" style={{ color: LIME }}>
                        {weekOverWeekPct >= 0 ? <TrendingUp className="h-3.5 w-3.5" /> : <TrendingDown className="h-3.5 w-3.5" />}
                        {Math.abs(weekOverWeekPct)}% {weekOverWeekPct >= 0 ? "more" : "less"} than last week
                      </span>
                    )}
                  </div>
                  <p className="mt-2 text-[34px] font-extrabold leading-none" style={{ color: LIME }}>{spent.value}<span className="ml-1 text-base font-semibold" style={{ color: LIME_DIM }}>{spent.unit}</span></p>
                  <div className="relative mt-3" style={{ height: 150 }}>
                    <Suspense fallback={<Skeleton className="h-full w-full rounded-xl" />}>
                      <HoursChart data={chartData} color={LIME} unit={spent.unit} dark />
                    </Suspense>
                    {weekTotalHours === 0 && (
                      <p className="pointer-events-none absolute inset-x-0 top-[34%] text-center text-[12px] font-medium" style={{ color: LIME_DIM }}>
                        No exam time this week yet. It will show here once you sit an exam.
                      </p>
                    )}
                  </div>
                </Panel>
              </div>

              {/* ── New Courses ── */}
              <Panel>
                <div className="flex items-center justify-between gap-3">
                  <PanelTitle title="New Courses" />
                  <ViewAll to="/exams" />
                </div>
                {courses.length === 0 ? (
                  <p className="mt-5 text-xs" style={{ color: DIM }}>No exams yet.</p>
                ) : (
                  <>
                    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                      {visibleCourses.map((it, i) => <CourseCard key={it.registration.id} it={it} tile={TILE_CYCLE[i % TILE_CYCLE.length]} pct={progressPct(it, now)} />)}
                    </div>
                    {coursePageCount > 1 && (
                      <div className="mt-4 flex items-center justify-center gap-3">
                        <button onClick={() => setCoursePage((p) => Math.max(0, p - 1))} disabled={clampedCoursePage === 0} aria-label="Previous"
                          className="flex h-7 w-7 items-center justify-center rounded-full transition disabled:opacity-30" style={{ border: `1px solid ${BORDER}`, color: FG }}>
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <span className="text-[11px]" style={{ color: DIM }}>{clampedCoursePage + 1} / {coursePageCount}</span>
                        <button onClick={() => setCoursePage((p) => Math.min(coursePageCount - 1, p + 1))} disabled={clampedCoursePage >= coursePageCount - 1} aria-label="Next"
                          className="flex h-7 w-7 items-center justify-center rounded-full transition disabled:opacity-30" style={{ border: `1px solid ${BORDER}`, color: FG }}>
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </>
                )}
              </Panel>
            </div>

            {/* ── Right column ── */}
            <div className="space-y-5">
              <PortalCalendar exams={exams!} todayCount={todaysSessions.length} />

              {/* ── Four numbers: two on top, two below ── */}
              <div className="grid grid-cols-2 gap-3">
                <StatCard icon={Target} tile="sun" value={summary && summary.avgScore !== null ? `${summary.avgScore}%` : "—"} label="Average Score" />
                <StatCard icon={GraduationCap} tile="kiwi" value={summary ? summary.completed : "—"} label="Completed Exams" />
                <StatCard icon={Timer} tile="carrot" value={`${spent.value} ${spent.unit}`} label="Time This Week" />
                <StatCard icon={Award} tile="tomato" value={summary ? summary.passed : "—"} label="Exams Passed" />
              </div>

              <Panel>
                <PanelTitle title="Quick Stats" />
                <div className="mt-3 divide-y" style={{ borderColor: BORDER }}>
                  <QuickRow icon={CalendarCheck} tile="kiwi" title="Tests & Exams" sub={upcomingExams.length > 0 ? `${upcomingExams.length} coming up` : "Nothing coming up"} to="/exams" />
                  <QuickRow icon={Flame} tile="carrot" title="Study Streak" sub={!summary ? "—" : summary.streak > 0 ? `${summary.streak} day${summary.streak === 1 ? "" : "s"}` : "No streak yet"} />
                  <QuickRow icon={Target} tile="tomato" title="Accuracy Rate" sub={!summary ? "—" : summary.avgScore !== null ? `${summary.avgScore}%` : "No results yet"} to="/results" />
                </div>
              </Panel>

              <Panel>
                <div className="flex items-center justify-between gap-3">
                  <PanelTitle title="Upcoming Events" />
                  <ViewAll to="/calendar" />
                </div>
                <div className="mt-3 space-y-3.5">
                  {upcomingExams.length === 0 && <p className="text-xs" style={{ color: DIM }}>Nothing coming up.</p>}
                  {upcomingExams.slice(0, 4).map((it, i) => (
                    <Link key={it.registration.id} to={`/exams/${it.registration.id}/checkin`} className="flex items-start gap-3 transition-opacity hover:opacity-80">
                      <span className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: TILE[TILE_CYCLE[i % TILE_CYCLE.length]].fg }} />
                      <span className="min-w-0">
                        <span className="block truncate text-[12.5px] font-semibold" style={{ color: FG }}>{it.exam.title}</span>
                        <span className="block text-[11px]" style={{ color: DIM }}>{whenLabel(new Date(startIso(it)!))}</span>
                      </span>
                    </Link>
                  ))}
                </div>
              </Panel>
            </div>
          </div>
        )}
      </div>
    </Shell>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────

/** The greeting banner. The look itself is shared with the Practice Tests page (see PortalBanner). */
function HeroBanner({ greeting, name, line, to, label }: { greeting: string; name: string; line: string; to: string; label: string }) {
  return (
    <PortalBanner chip={`${greeting},`} title={name} line={line}>
      <BannerButton to={to}>{label}</BannerButton>
    </PortalBanner>
  );
}

function Panel({ children, dark }: { children: ReactNode; dark?: boolean }) {
  return (
    <div className="rounded-[24px] p-5" style={{ background: dark ? BLACK : CARD, border: `1px solid ${dark ? BLACK : BORDER}`, boxShadow: SHADOW }}>{children}</div>
  );
}
function PanelTitle({ title, sub, dark }: { title: string; sub?: string; dark?: boolean }) {
  return (
    <div>
      <h2 className="text-[15px] font-bold" style={{ color: dark ? LIME : FG }}>{title}</h2>
      {sub && <p className="mt-0.5 text-[11px]" style={{ color: dark ? LIME_DIM : DIM }}>{sub}</p>}
    </div>
  );
}
function ViewAll({ to }: { to: string }) {
  return <Link to={to} className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold hover:opacity-70" style={{ color: FG }}>View all <ArrowRight className="h-3 w-3" /></Link>;
}
function Tile({ icon: Icon, tile, size = 44 }: { icon: LucideIcon; tile: TileKey; size?: number }) {
  return (
    <span className="flex shrink-0 items-center justify-center rounded-2xl" style={{ width: size, height: size, background: TILE[tile].bg }}>
      <Icon style={{ color: TILE[tile].fg, width: size * 0.45, height: size * 0.45 }} />
    </span>
  );
}
function StatCard({ icon, tile, value, label }: { icon: LucideIcon; tile: TileKey; value: string | number; label: string }) {
  return (
    // The cards sit two across in the narrow right-hand column: icon and number side by side on top, the label under them
    // across the full width so it never has to wrap.
    <div className="rounded-[18px] p-3" style={{ background: CARD, border: `1px solid ${BORDER}`, boxShadow: SHADOW }}>
      <div className="flex items-center gap-2.5">
        <Tile icon={icon} tile={tile} size={32} />
        <p className="min-w-0 truncate text-[20px] font-extrabold leading-none" style={{ color: FG }}>{value}</p>
      </div>
      <p className="mt-2 truncate text-[11px] font-medium leading-tight" style={{ color: DIM }}>{label}</p>
    </div>
  );
}
function QuickRow({ icon, tile, title, sub, to }: { icon: LucideIcon; tile: TileKey; title: string; sub: string; to?: string }) {
  const inner = (
    <>
      <Tile icon={icon} tile={tile} size={40} />
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-semibold" style={{ color: FG }}>{title}</span>
        <span className="block text-[11px]" style={{ color: DIM }}>{sub}</span>
      </span>
      {to && <ChevronRight className="h-4 w-4 shrink-0" style={{ color: FG }} />}
    </>
  );
  return to
    ? <Link to={to} className="flex items-center gap-3 py-3 transition-opacity hover:opacity-80" style={{ borderColor: BORDER }}>{inner}</Link>
    : <div className="flex items-center gap-3 py-3" style={{ borderColor: BORDER }}>{inner}</div>;
}

// Circular progress ring: plain SVG, no charting library for a single value.
function ProgressRing({ pct }: { pct: number | null }) {
  const clamped = Math.max(0, Math.min(100, pct ?? 0));
  const r = 52, c = 2 * Math.PI * r;
  return (
    <div className="relative flex h-[148px] w-[148px] items-center justify-center">
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90">
        <circle cx="60" cy="60" r={r} fill="none" stroke={SURFACE} strokeWidth="11" />
        <circle cx="60" cy="60" r={r} fill="none" stroke={FOREST} strokeWidth="11" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c - (clamped / 100) * c} style={{ transition: "stroke-dashoffset 600ms ease" }} />
      </svg>
      <div className="absolute flex flex-col items-center">
        <span className="text-[28px] font-extrabold leading-none" style={{ color: FG }}>{pct === null ? "—" : `${Math.round(clamped)}%`}</span>
        <span className="mt-1 text-[11px]" style={{ color: DIM }}>Average</span>
      </div>
    </div>
  );
}

// A course = one of the student's exams: icon, title, subject, progress and a play button.
function CourseCard({ it, tile, pct }: { it: ExamListItem; tile: TileKey; pct: number }) {
  return (
    <Link to={openTo(it)} className="group flex flex-col justify-between gap-3 rounded-2xl p-3 transition-colors hover:bg-[var(--card-2)]" style={{ background: SURFACE }}>
      {/* The thumbnail: the exam's own picture if it has one, otherwise the default illustration, on a soft tint. */}
      <div className="flex aspect-[16/9] w-full items-center justify-center overflow-hidden rounded-xl" style={{ background: TILE[tile].bg }}>
        {it.exam.coverImage
          ? <img src={it.exam.coverImage} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />
          : <img src={DEFAULT_THUMBNAIL} alt="" aria-hidden="true" loading="lazy" decoding="async" width={520} height={520} className="h-full w-full object-contain p-1.5" />}
      </div>
      <div className="min-w-0 px-0.5">
        <p className="line-clamp-2 text-[13px] font-bold leading-snug" style={{ color: FG }}>{it.exam.title}</p>
        <p className="mt-0.5 truncate text-[11px]" style={{ color: DIM }}>{it.exam.subject ?? "General"}</p>
      </div>
      <div className="flex items-center gap-3">
        <span className="text-[11px] font-bold" style={{ color: FG }}>{pct}%</span>
        <div className="h-1.5 flex-1 rounded-full" style={{ background: "var(--border)" }}><div className="h-full rounded-full" style={{ width: `${pct}%`, background: TILE[tile].fg }} /></div>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: FOREST, color: CREAM }} aria-hidden="true"><Play className="h-3.5 w-3.5 fill-current" /></span>
      </div>
    </Link>
  );
}
