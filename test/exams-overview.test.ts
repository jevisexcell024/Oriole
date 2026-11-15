import { describe, it, expect } from "vitest";
import { buildExamsOverview, examState, type OverviewData } from "../server/examsOverview.ts";
import type { Exam, Question, User, Attempt, Registration } from "../shared/types.ts";

const NOW = Date.parse("2026-11-15T12:00:00Z");
const iso = (offsetHours: number) => new Date(NOW + offsetHours * 3_600_000).toISOString();

const exam = (id: string, over: Partial<Exam> = {}): Exam => ({
  id, tenantId: "T", title: `Exam ${id}`, code: id.toUpperCase(), description: "", durationMinutes: 60, passingScore: 50,
  proctored: false, status: "published", enrollment: "open", lockdown: {} as Exam["lockdown"], createdAt: iso(-100), ...over,
}) as Exam;
const question = (id: string, examId: string, type: string, points = 1): Question => ({ id, examId, tenantId: "T", type, points } as unknown as Question);
const student = (id: string, tenantId = "T"): User => ({ id, tenantId, role: "candidate", email: `${id}@x.edu`, name: id } as unknown as User);
const reg = (id: string, examId: string, candidateId: string): Registration => ({ id, examId, candidateId, tenantId: "T" } as unknown as Registration);
const attempt = (id: string, examId: string, over: Partial<Attempt> = {}): Attempt => ({ id, examId, tenantId: "T", status: "submitted", score: 50, ...over } as unknown as Attempt);

const empty = (): OverviewData => ({ exams: [], questions: [], registrations: [], attempts: [], users: [], classes: [], certificates: [] });
const ctx = { tenantId: "T", nowMs: NOW, passMark: 55 };

describe("examState", () => {
  it("tells draft, scheduled, live, grading and closed apart", () => {
    expect(examState(exam("a", { status: "draft" }), 0, NOW)).toBe("draft");
    expect(examState(exam("a", { availableFrom: iso(48) }), 0, NOW)).toBe("scheduled");
    expect(examState(exam("a", { availableFrom: iso(-1), availableUntil: iso(2) }), 0, NOW)).toBe("live");
    expect(examState(exam("a"), 0, NOW)).toBe("live"); // published with no window = open now
    expect(examState(exam("a", { availableFrom: iso(-48), availableUntil: iso(-24) }), 3, NOW)).toBe("grading");
    expect(examState(exam("a", { availableFrom: iso(-48), availableUntil: iso(-24) }), 0, NOW)).toBe("closed");
  });
  it("keeps an open exam 'live' even while some early scripts wait to be marked", () => {
    expect(examState(exam("a", { availableFrom: iso(-1), availableUntil: iso(2) }), 5, NOW)).toBe("live");
  });
});

describe("buildExamsOverview", () => {
  it("reports an empty school without dividing by zero", () => {
    const o = buildExamsOverview(empty(), ctx);
    expect(o.cards).toEqual({ totalExams: 0, totalStudents: 0, certified: 0, upcoming: 0, reviewPct: 0, pendingReviews: 0 });
    expect(o.exams).toEqual([]);
    expect(o.enrollBySubject).toEqual([]);
    expect(o.subjectAvg).toEqual([]);
    expect(o.questionPattern).toEqual({ mcq: 0, written: 0, viva: 0 });
    expect(o.passMark).toBe(55);
  });

  it("only counts this school's real (non-practice) exams and students", () => {
    const d = empty();
    d.exams = [exam("a"), exam("p", { practice: true }), exam("o", { tenantId: "OTHER" })];
    d.users = [student("s1"), student("s2"), student("x", "OTHER")];
    const o = buildExamsOverview(d, ctx);
    expect(o.cards.totalExams).toBe(1);
    expect(o.cards.totalStudents).toBe(2);
    expect(o.exams.map((e) => e.id)).toEqual(["a"]);
  });

  it("gives each exam its student count, question pattern and state", () => {
    const d = empty();
    d.exams = [
      exam("math", { subject: "Mathematics", availableFrom: iso(72) }),
      exam("draft", { status: "draft" }),
      exam("sci", { subject: "Science", availableFrom: iso(-72), availableUntil: iso(-48) }),
    ];
    d.users = [student("s1"), student("s2"), student("s3")];
    d.registrations = [reg("r1", "math", "s1"), reg("r2", "math", "s2"), reg("r3", "sci", "s3")];
    d.questions = [question("q1", "math", "mcq"), question("q2", "math", "essay"), question("q3", "math", "short"), question("q4", "sci", "code")];
    d.attempts = [attempt("a1", "sci", { gradingStatus: "pending_review" })];
    const byId = Object.fromEntries(buildExamsOverview(d, ctx).exams.map((e) => [e.id, e]));
    expect(byId.math.students).toBe(2);
    expect(byId.math.pattern).toEqual(["mcq", "written"]); // shorts count as written
    expect(byId.math.state).toBe("scheduled");
    expect(byId.draft.students).toBe(0);
    expect(byId.draft.pattern).toEqual([]);
    expect(byId.draft.state).toBe("draft");
    expect(byId.sci.pattern).toEqual(["viva"]);
    expect(byId.sci.state).toBe("grading");
  });

  it("works out the headline cards", () => {
    const d = empty();
    d.exams = [exam("a", { availableFrom: iso(24) }), exam("b")];
    d.users = [student("s1")];
    d.attempts = [attempt("a1", "b", { gradingStatus: "pending_review" }), attempt("a2", "b", { gradingStatus: "released" }), attempt("a3", "b", { gradingStatus: "released" }), attempt("a4", "b", { gradingStatus: "released" })];
    const o = buildExamsOverview(d, ctx);
    expect(o.cards.upcoming).toBe(1);
    expect(o.cards.pendingReviews).toBe(1);
    expect(o.cards.reviewPct).toBe(25); // 1 of 4 submitted scripts
  });

  it("merges enrolment by subject and rolls the smallest into 'other'", () => {
    const d = empty();
    const subjects = ["Maths", "Maths", "English", "Science", "ICT", "Art", "Music"];
    d.exams = subjects.map((s, i) => exam(`e${i}`, { subject: s }));
    d.users = Array.from({ length: 20 }, (_, i) => student(`s${i}`));
    let r = 0;
    const enrol = (examId: string, n: number) => { for (let i = 0; i < n; i++) d.registrations.push(reg(`r${r}`, examId, `s${r++ % 20}`)); };
    enrol("e0", 5); enrol("e1", 4); // Maths = 9 across two exams
    enrol("e2", 6); enrol("e3", 3); enrol("e4", 2); enrol("e5", 1); enrol("e6", 1);
    const o = buildExamsOverview(d, ctx);
    expect(o.totalEnroll).toBe(22);
    expect(o.enrollBySubject.map((s) => [s.subject, s.count])).toEqual([["Maths", 9], ["English", 6], ["Science", 3], ["ICT", 2], ["", 2]]);
    expect(o.enrollBySubject.at(-1)?.other).toBe(true);
    expect(o.enrollBySubject.reduce((p, s) => p + s.count, 0)).toBe(o.totalEnroll);
  });

  it("averages scores per subject across exams, and says null (not 0) when nobody has submitted", () => {
    const d = empty();
    d.exams = [exam("m1", { subject: "Maths" }), exam("m2", { subject: "Maths" }), exam("e1", { subject: "English" }), exam("i1", { subject: "ICT" })];
    d.attempts = [attempt("a1", "m1", { score: 40 }), attempt("a2", "m2", { score: 80 }), attempt("a3", "e1", { score: 70 })];
    const o = buildExamsOverview(d, ctx);
    const by = Object.fromEntries(o.subjectAvg.map((s) => [s.subject, s]));
    expect(by.Maths).toMatchObject({ score: 60, count: 2 });
    expect(by.English).toMatchObject({ score: 70, count: 1 });
    expect(by.ICT).toMatchObject({ score: null, count: 0 });
    expect(o.subjectAvg[0].subject).toBe("Maths"); // most submissions first
  });

  it("keeps the older fields other pages still read", () => {
    const d = empty();
    d.exams = [exam("a", { subject: "Maths" })];
    d.users = [student("s1")];
    d.registrations = [reg("r1", "a", "s1")];
    const o = buildExamsOverview(d, ctx);
    expect(o.subjectsEnroll[0]).toMatchObject({ subject: "Maths", count: 1, pct: 100 });
    expect(o.subjectScores).toEqual([{ subject: "Maths", score: 0 }]);
    expect(o.exams[0]).toMatchObject({ id: "a", status: "published", scheduledStart: null, durationMinutes: 60 });
  });
});
