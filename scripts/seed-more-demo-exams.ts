// More demo exams for local development, so the student Exams page has something to show in every state: open now,
// opening soon, awaiting approval, closed (missed), completed and passed, completed and failed, and waiting to be marked.
//
// Additive like scripts/seed-demo-exams.ts: every row is an upsert keyed on a `demo2_*` id, so it is safe to re-run and
// never deletes anything. It refuses to run against a real database: it only works on the embedded local one (no
// DATABASE_URL), so it can never write demo exams into production.
//
// Usage (the embedded env file is the dev one that has no DATABASE_URL; stop the dev server first, since the embedded
// database allows one process at a time, then start it again):
//   npx tsx --env-file=<embedded.env> scripts/seed-more-demo-exams.ts [candidate-email | --all]

if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL is set, so this would write to a real database. This script only runs on the embedded local one. Nothing was changed.");
  process.exit(1);
}

import { db, initDb, answerStore } from "../server/db.ts";
import { DEFAULT_LOCKDOWN } from "../shared/types.ts";
import type { Answer, Attempt, Exam, Question, Registration } from "../shared/types.ts";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

await initDb();
const wanted = process.argv.slice(2).find((a) => !a.startsWith("--"))?.toLowerCase();
const candidates = db.data.users.filter((u) => u.role === "candidate");
// One candidate (by email), every candidate with --all, or the first one by default.
const picked = wanted ? candidates.filter((u) => u.email.toLowerCase() === wanted) : process.argv.includes("--all") ? candidates : candidates.slice(0, 1);
if (picked.length === 0) {
  console.error(wanted ? `No candidate with email ${wanted}.` : "No candidate account found.");
  process.exit(1);
}
// The exams belong to one school, so only candidates of the first one's school get them.
const tenantId = picked[0].tenantId;
const targets = picked.filter((u) => u.tenantId === tenantId);
const lockdown = { ...DEFAULT_LOCKDOWN, webcam: false, faceMonitoring: false };
// Registrations, attempts and answers are per candidate. The first candidate keeps the plain ids; the others get their id appended.
const sfxFor = (c: (typeof targets)[number]) => (c.id === candidates[0].id ? "" : `_${c.id}`);

type Q = { type: "mcq" | "true_false" | "short"; prompt: string; options?: string[]; correct: string; points: number };
interface Spec {
  key: string; title: string; code: string; subject: string; description: string; minutes: number; pass: number;
  from: number | null; until: number | null;           // window, in ms from now (null = no limit)
  state: "open" | "upcoming" | "pending" | "closed" | "done";
  qs: Q[];
  // For finished exams: what the student answered (one per question), when they sat it, and whether a marker is still needed.
  picks?: string[]; sat?: number; needsMarking?: boolean;
}

const tf = (prompt: string, correct: "true" | "false", points: number): Q => ({ type: "true_false", prompt, options: ["true", "false"], correct, points });
const mc = (prompt: string, options: string[], correct: string, points: number): Q => ({ type: "mcq", prompt, options, correct, points });
const sh = (prompt: string, correct: string, points: number): Q => ({ type: "short", prompt, correct, points });

const SPECS: Spec[] = [
  // ── Open now ──
  { key: "math_practice", title: "Mathematics Practice Test", code: "MTH-PRAC", subject: "Mathematics", minutes: 45, pass: 50, state: "open", from: null, until: 365 * DAY,
    description: "Practice paper on algebra and number work. Open now.",
    qs: [mc("What is 15% of 200?", ["20", "25", "30", "35"], "30", 10), mc("Solve for x: 3x + 5 = 20", ["3", "4", "5", "6"], "5", 10), tf("The square root of 81 is 9.", "true", 10), sh("What is 7 squared? (a number)", "49", 10)] },
  { key: "science_assessment", title: "Science Assessment", code: "SCI-ASSESS", subject: "Science", minutes: 60, pass: 50, state: "open", from: null, until: 365 * DAY,
    description: "General science assessment covering physics, chemistry and biology basics. Open now.",
    qs: [mc("Which gas do plants take in for photosynthesis?", ["Oxygen", "Nitrogen", "Carbon dioxide", "Hydrogen"], "Carbon dioxide", 10), tf("Water boils at 100 °C at sea level.", "true", 10), mc("What is the chemical symbol for sodium?", ["S", "So", "Na", "N"], "Na", 10)] },
  { key: "english_language", title: "English Language Test", code: "ENG-LANG", subject: "English", minutes: 30, pass: 50, state: "open", from: null, until: 365 * DAY,
    description: "Grammar, vocabulary and comprehension. Open now.",
    qs: [mc("Choose the correct sentence.", ["She don't like tea.", "She doesn't like tea.", "She not like tea.", "She no like tea."], "She doesn't like tea.", 10), mc("A word with the opposite meaning is called a…", ["Synonym", "Antonym", "Homonym", "Acronym"], "Antonym", 10), sh("What is the plural of 'child'? (one word)", "children", 10)] },
  { key: "chem_basics", title: "Chemistry Basics Quiz", code: "CHM-101Q", subject: "Chemistry", minutes: 20, pass: 60, state: "open", from: null, until: 365 * DAY,
    description: "A short quiz on atoms, elements and the periodic table. Open now.",
    qs: [mc("What is the atomic number of carbon?", ["4", "6", "8", "12"], "6", 10), tf("Noble gases are highly reactive.", "false", 10), mc("H2O is the formula for…", ["Hydrogen", "Water", "Peroxide", "Ozone"], "Water", 10)] },

  // ── Opening soon ──
  { key: "geo_maps", title: "Geography Map Skills Quiz", code: "GEO-MAP", subject: "Geography", minutes: 25, pass: 50, state: "upcoming", from: 6 * HOUR, until: 30 * HOUR,
    description: "Reading maps, scales and grid references. Opens later today.",
    qs: [mc("On a map, the scale 1:50 000 means 1 cm represents…", ["50 m", "500 m", "5 km", "50 km"], "500 m", 10), tf("Lines of latitude run east to west.", "true", 10), mc("Which instrument shows direction?", ["Barometer", "Compass", "Altimeter", "Odometer"], "Compass", 10)] },
  { key: "bio_midterm", title: "Biology Midterm", code: "BIO-MID", subject: "Biology", minutes: 45, pass: 50, state: "upcoming", from: 2 * DAY, until: 2 * DAY + 4 * HOUR,
    description: "Cells, tissues and basic genetics. Opens in two days.",
    qs: [mc("Which organelle produces most of a cell's energy?", ["Nucleus", "Mitochondrion", "Ribosome", "Golgi body"], "Mitochondrion", 10), tf("DNA is found in the nucleus of a human cell.", "true", 10), sh("What is the green pigment in plants called? (one word)", "chlorophyll", 10)] },
  { key: "econ_principles", title: "Economics Principles Test", code: "ECO-PRIN", subject: "Economics", minutes: 60, pass: 50, state: "upcoming", from: 5 * DAY, until: 5 * DAY + 5 * HOUR,
    description: "Supply and demand, scarcity and opportunity cost. Opens in five days.",
    qs: [mc("When demand rises and supply stays the same, price usually…", ["Falls", "Rises", "Stays the same", "Becomes zero"], "Rises", 10), tf("Scarcity means resources are unlimited.", "false", 10)] },

  // ── Needs approval, and one that was missed ──
  { key: "history_survey", title: "History Survey Test", code: "HIS-SURV", subject: "History", minutes: 30, pass: 50, state: "pending", from: null, until: 365 * DAY,
    description: "World history survey. Your registration is waiting for approval.",
    qs: [mc("Which civilisation built the pyramids at Giza?", ["Roman", "Egyptian", "Greek", "Maya"], "Egyptian", 10), tf("The Second World War ended in 1945.", "true", 10)] },
  { key: "lit_review", title: "Literature Review Quiz", code: "LIT-REV", subject: "Literature", minutes: 20, pass: 50, state: "closed", from: -6 * DAY, until: -3 * DAY,
    description: "Closed: the window ended three days ago.",
    qs: [mc("Who wrote 'Romeo and Juliet'?", ["Dickens", "Shakespeare", "Austen", "Orwell"], "Shakespeare", 10), tf("A sonnet has fourteen lines.", "true", 10)] },

  // ── Finished ──
  { key: "math_quiz", title: "Mathematics Quiz", code: "MTH-Q1", subject: "Mathematics", minutes: 45, pass: 50, state: "done", from: -12 * DAY, until: -9 * DAY, sat: -10 * DAY,
    description: "Completed: 100%, passed.",
    qs: [mc("What is 9 × 7?", ["56", "63", "72", "81"], "63", 20), mc("What is the next prime after 7?", ["9", "10", "11", "13"], "11", 20), tf("A triangle has 180° in total.", "true", 20), sh("What is 1/4 as a percentage? (a number)", "25", 20), mc("What is 2³?", ["6", "8", "9", "12"], "8", 20)],
    picks: ["63", "11", "true", "25", "8"] },
  { key: "science_mid", title: "Science Midterm", code: "SCI-MID", subject: "Science", minutes: 60, pass: 50, state: "done", from: -14 * DAY, until: -11 * DAY, sat: -12 * DAY,
    description: "Completed: 80%, passed.",
    qs: [mc("What force pulls objects towards the Earth?", ["Friction", "Gravity", "Magnetism", "Tension"], "Gravity", 20), tf("Sound travels faster than light.", "false", 20), mc("Which planet is closest to the Sun?", ["Venus", "Earth", "Mercury", "Mars"], "Mercury", 20), sh("What is H2O commonly called? (one word)", "water", 20), mc("What is the boiling point of water in °C?", ["50", "90", "100", "120"], "100", 20)],
    picks: ["Gravity", "false", "Mercury", "water", "90"] },
  { key: "english_essay", title: "English Essay Test", code: "ENG-ESS", subject: "English", minutes: 30, pass: 50, state: "done", from: -16 * DAY, until: -13 * DAY, sat: -14 * DAY,
    description: "Completed: 40%, not passed.",
    qs: [mc("Which is a noun?", ["Quickly", "Happiness", "Run", "Blue"], "Happiness", 20), tf("A comma can join two full sentences on its own.", "false", 20), mc("Choose the past tense of 'go'.", ["Goed", "Gone", "Went", "Going"], "Went", 20), sh("What do we call a word that describes a verb? (one word)", "adverb", 20), mc("A metaphor is…", ["A direct comparison", "A sound word", "A rhyme", "A question"], "A direct comparison", 20)],
    picks: ["Happiness", "true", "Gone", "adjective", "A direct comparison"] },
  { key: "history_sources", title: "History Source Analysis", code: "HIS-SRC", subject: "History", minutes: 30, pass: 50, state: "done", from: -3 * DAY, until: -1 * DAY, sat: -2 * DAY, needsMarking: true,
    description: "Completed: waiting to be marked.",
    qs: [mc("A primary source is…", ["A textbook", "Evidence from the time studied", "A film", "An opinion"], "Evidence from the time studied", 50), sh("Name one limitation of a single source. (a few words)", "bias", 50)],
    picks: ["Evidence from the time studied", "It only shows one point of view"] },
];

// ── Build the rows ───────────────────────────────────────────────────────
const exams: Exam[] = [], questions: Question[] = [], registrations: Registration[] = [], attempts: Attempt[] = [], answers: Answer[] = [];

for (const s of SPECS) {
  const examId = `demo2_${s.key}`;
  const exam = {
    id: examId, tenantId, proctored: false, status: "published", enrollment: "open", lockdown, shuffleQuestions: true, shuffleOptions: true, createdAt: iso(-20 * DAY),
    title: s.title, code: s.code, subject: s.subject, description: s.description, durationMinutes: s.minutes, passingScore: s.pass,
    availableFrom: s.from === null ? null : iso(s.from), availableUntil: s.until === null ? null : iso(s.until),
    ...(s.state === "done" && !s.needsMarking ? { resultsReleaseAt: iso((s.sat ?? 0) + 2 * DAY) } : {}),
  } as Exam;
  exams.push(exam);

  const qs = s.qs.map((q, i) => ({
    id: `demo2_q_${s.key}_${i + 1}`, examId, tenantId, type: q.type, prompt: q.prompt, ...(q.options ? { options: q.options } : {}), correctAnswer: q.correct, points: q.points,
  }) as Question);
  questions.push(...qs);

  for (const candidate of targets) {
  const sfx = sfxFor(candidate);
  const regId = `demo2_reg_${s.key}${sfx}`;
  const reg: Registration = { id: regId, tenantId, examId, candidateId: candidate.id, status: "registered", approval: s.state === "pending" ? "pending" : "confirmed", scheduledStart: s.state === "upcoming" && s.from !== null ? iso(s.from) : null, systemCheckPassed: false, createdAt: iso(-5 * DAY) };
  if (s.state === "done") {
    const startedMs = (s.sat ?? -1 * DAY);
    Object.assign(reg, { status: "submitted", scheduledStart: iso(startedMs), systemCheckPassed: true, checkedInAt: iso(startedMs - 5 * 60_000) });
    const attemptId = `demo2_attempt_${s.key}${sfx}`;
    const picks = s.picks ?? [];
    const graded = qs.map((q, i) => {
      const pick = picks[i] ?? "";
      const correct = pick.toLowerCase() === String(q.correctAnswer).toLowerCase();
      return { q, pick, correct };
    });
    const total = qs.reduce((a, q) => a + q.points, 0);
    const earned = graded.reduce((a, g) => a + (g.correct ? g.q.points : 0), 0);
    const score = s.needsMarking ? 0 : Math.round((earned / total) * 100);
    attempts.push({
      id: attemptId, tenantId, registrationId: regId, examId, candidateId: candidate.id,
      startedAt: iso(startedMs), submittedAt: iso(startedMs + Math.round(s.minutes * 0.7) * 60_000), durationMinutes: s.minutes,
      score, rawScore: score, passed: s.needsMarking ? null : score >= s.pass, status: "submitted",
      gradingStatus: s.needsMarking ? "pending_review" : "auto_graded", ...(s.needsMarking ? {} : { releasedAt: iso(startedMs + 2 * DAY) }),
      questionIds: qs.map((q) => q.id),
    } as Attempt);
    if (!s.needsMarking) {
      graded.forEach((g, i) => answers.push({ id: `demo2_ans_${s.key}_${i + 1}${sfx}`, attemptId, questionId: g.q.id, value: g.pick, correct: g.correct, awardedPoints: g.correct ? g.q.points : 0, gradedBy: "auto" } as Answer));
    }
  }
  registrations.push(reg);
  }
}

// ── Write (upserts only) ─────────────────────────────────────────────────
const put = async <T extends { id: string }>(key: "exams" | "questions" | "registrations" | "attempts", rows: T[]) => {
  const list = db.data[key] as unknown as { id: string }[];
  for (const row of rows) {
    const i = list.findIndex((r) => r.id === row.id);
    if (i >= 0) list[i] = row; else list.push(row);
    await db.upsert(key, row as never);
  }
};
await put("exams", exams);
await put("questions", questions);
// The API auto-enrols candidates in open published exams, so a registration for (candidate, exam) may already exist under
// a random id. /api/exams uses the first match, so drop those before inserting ours.
for (const r of registrations) {
  const dupes = db.data.registrations.filter((x) => x.candidateId === r.candidateId && x.examId === r.examId && x.id !== r.id);
  for (const d of dupes) await db.remove("registrations", d.id);
  db.data.registrations = db.data.registrations.filter((x) => !dupes.includes(x));
}
await put("registrations", registrations);
await put("attempts", attempts);
for (const a of answers) await answerStore.upsert(a);

console.log(`More demo data written for: ${targets.map((c) => `${c.name} <${c.email}>`).join(", ")}`);
console.log(`  ${exams.length} exams, ${questions.length} questions, ${registrations.length} registrations, ${attempts.length} finished attempts.`);
process.exit(0);
