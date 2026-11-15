import type { Exam, Question, User, Attempt, Registration, ClassGroup, Certificate } from "../shared/types.ts";

// The numbers behind the Manage Exams page (GET /api/admin/exams-overview), kept free of Express and the
// database so they can be tested. Everything is scoped to one school (tenant).

export interface OverviewData {
  exams: Exam[]; questions: Question[]; registrations: Registration[]; attempts: Attempt[];
  users: User[]; classes: ClassGroup[]; certificates: Certificate[];
}
export interface OverviewContext {
  tenantId: string | null;
  nowMs: number;
  /** The school's default pass mark (%), drawn as a tick on the subject-score bars. */
  passMark: number;
}

export type ExamState = "draft" | "scheduled" | "live" | "grading" | "closed";
export type PatternBucket = "mcq" | "written" | "viva";

type Bucket = "mcq" | "shorts" | "written" | "viva";
const bucketOf = (t: string): Bucket =>
  (["mcq", "multi_select", "true_false"].includes(t) ? "mcq" : t === "short" ? "shorts" : t === "code" ? "viva" : "written");

const PALETTE = ["#15805A", "#2BAE84", "#E9B949", "#9DD3BE", "#0E8F8A", "#5B8DEF"];
const ENROLL_SLICES = 4;
const SUBJECT_ROWS = 6;

/** Where an exam is in its life: a draft, waiting for its window, open now, closed with scripts still to mark, or simply closed. */
export function examState(e: Exam, pendingReviews: number, nowMs: number): ExamState {
  if (e.status === "draft") return "draft";
  const from = e.availableFrom ? Date.parse(e.availableFrom) : null;
  const until = e.availableUntil ? Date.parse(e.availableUntil) : null;
  if (from !== null && from > nowMs) return "scheduled";
  if (until !== null && until < nowMs) return pendingReviews > 0 ? "grading" : "closed";
  return "live";
}

export function buildExamsOverview(d: OverviewData, ctx: OverviewContext) {
  const { tenantId, nowMs } = ctx;
  const realExams = d.exams.filter((e) => !e.practice && e.tenantId === tenantId);
  const realExamIds = new Set(realExams.map((e) => e.id));
  const examById = (id: string) => d.exams.find((e) => e.id === id);
  const candidateIds = new Set(d.users.filter((u) => u.role === "candidate" && u.tenantId === tenantId).map((u) => u.id));
  const submitted = d.attempts.filter((a) => a.status === "submitted" && realExamIds.has(a.examId));

  const tenantQuestions = d.questions.filter((q) => realExamIds.has(q.examId));
  const qByExam = new Map<string, Question[]>();
  for (const q of tenantQuestions) { const a = qByExam.get(q.examId) ?? []; a.push(q); qByExam.set(q.examId, a); }
  const classOf = (examId: string) => d.classes.find((c) => c.tenantId === tenantId && c.assignments.some((a) => a.examId === examId))?.name ?? null;

  const pendingAttempts = d.attempts.filter((a) => a.gradingStatus === "pending_review" && realExamIds.has(a.examId));
  const pendingReviews = pendingAttempts.length;
  const pendingByExam = new Map<string, number>();
  for (const a of pendingAttempts) pendingByExam.set(a.examId, (pendingByExam.get(a.examId) ?? 0) + 1);
  const reviewPct = submitted.length ? Math.round((pendingReviews / submitted.length) * 100) : 0;
  const upcoming = realExams.filter((e) => e.availableFrom && new Date(e.availableFrom).getTime() > nowMs).length;

  // Enrollment per exam → "most interested subjects".
  const enrollByExam = new Map<string, number>();
  for (const r of d.registrations) { if (!candidateIds.has(r.candidateId)) continue; enrollByExam.set(r.examId, (enrollByExam.get(r.examId) ?? 0) + 1); }
  const totalEnroll = [...enrollByExam.values()].reduce((p, c) => p + c, 0);
  const subjectsEnroll = [...enrollByExam.entries()]
    .map(([id, count]) => ({ subject: examById(id)?.subject || examById(id)?.title || "Exam", count }))
    .sort((a, b) => b.count - a.count).slice(0, ENROLL_SLICES)
    .map((s, i) => ({ subject: s.subject, count: s.count, pct: totalEnroll ? Math.round((s.count / totalEnroll) * 100) : 0, color: PALETTE[i] }));

  // The same enrolment, but one entry per SUBJECT (two maths exams are one "Mathematics"), the biggest few
  // named and the rest rolled into one "other" slice so the pieces add up to the whole.
  const bySubject = new Map<string, number>();
  for (const [id, count] of enrollByExam) {
    const label = examById(id)?.subject || examById(id)?.title || "Exam";
    bySubject.set(label, (bySubject.get(label) ?? 0) + count);
  }
  const ranked = [...bySubject.entries()].map(([subject, count]) => ({ subject, count })).sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject));
  const pctOf = (n: number) => (totalEnroll ? Math.round((n / totalEnroll) * 100) : 0);
  const enrollBySubject: { subject: string; count: number; pct: number; other?: boolean }[] =
    ranked.slice(0, ENROLL_SLICES).map((s) => ({ ...s, pct: pctOf(s.count) }));
  const rest = ranked.slice(ENROLL_SLICES).reduce((p, s) => p + s.count, 0);
  if (rest > 0) enrollBySubject.push({ subject: "", count: rest, pct: pctOf(rest), other: true });

  // Question-pattern distribution (shorts folded into written for a 3-way display).
  const patt = { mcq: 0, written: 0, viva: 0 };
  for (const q of tenantQuestions) { const b = bucketOf(q.type); patt[b === "shorts" ? "written" : b]++; }
  const pTotal = patt.mcq + patt.written + patt.viva || 1;
  const questionPattern = {
    mcq: Math.round((patt.mcq / pTotal) * 100),
    written: Math.round((patt.written / pTotal) * 100),
    viva: Math.round((patt.viva / pTotal) * 100),
  };

  // Subject-wise average score (one entry per exam — kept as it was for anything still reading it).
  const scoreByExam = new Map<string, number[]>();
  for (const a of submitted) { const arr = scoreByExam.get(a.examId) ?? []; arr.push(a.score ?? 0); scoreByExam.set(a.examId, arr); }
  const subjectScores = realExams.slice(0, 8).map((e) => {
    const arr = scoreByExam.get(e.id) ?? [];
    return { subject: e.subject || e.code || e.title.slice(0, 12), score: arr.length ? Math.round(arr.reduce((p, c) => p + c, 0) / arr.length) : 0 };
  });

  // Average score per SUBJECT across every submitted attempt of its exams; null when nobody has submitted yet.
  const subjectKey = (e: Exam) => e.subject || e.code || e.title.slice(0, 12);
  const scoresBySubject = new Map<string, number[]>();
  for (const e of realExams) {
    const key = subjectKey(e);
    scoresBySubject.set(key, [...(scoresBySubject.get(key) ?? []), ...(scoreByExam.get(e.id) ?? [])]);
  }
  const subjectAvg = [...scoresBySubject.entries()]
    .map(([subject, arr]) => ({ subject, count: arr.length, score: arr.length ? Math.round(arr.reduce((p, c) => p + c, 0) / arr.length) : null }))
    .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject))
    .slice(0, SUBJECT_ROWS);

  const exams = realExams.map((e) => {
    const qs = qByExam.get(e.id) ?? [];
    const counts: Record<Bucket, number> = { mcq: 0, shorts: 0, written: 0, viva: 0 };
    for (const q of qs) counts[bucketOf(q.type)]++;
    const dominant = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    const pattern: PatternBucket[] = [];
    if (counts.mcq > 0) pattern.push("mcq");
    if (counts.written + counts.shorts > 0) pattern.push("written");
    if (counts.viva > 0) pattern.push("viva");
    return {
      id: e.id, title: e.title, code: e.code, status: e.status,
      subject: e.subject ?? null, coverImage: e.coverImage ?? null,
      className: classOf(e.id),
      scheduledStart: e.availableFrom ?? null,
      durationMinutes: e.durationMinutes,
      marks: qs.reduce((p, q) => p + (q.points || 0), 0),
      questionCount: qs.length,
      type: dominant && dominant[1] > 0 ? dominant[0] : "mcq",
      students: enrollByExam.get(e.id) ?? 0,
      pattern,
      state: examState(e, pendingByExam.get(e.id) ?? 0, nowMs),
    };
  });

  const certified = d.certificates.filter((c) => c.tenantId === tenantId).length;
  return {
    cards: { totalExams: realExams.length, totalStudents: candidateIds.size, certified, upcoming, reviewPct, pendingReviews },
    subjectsEnroll, totalEnroll, questionPattern, subjectScores, exams,
    enrollBySubject, subjectAvg, passMark: ctx.passMark,
  };
}
