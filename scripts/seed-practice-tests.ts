// Demo practice tests for local development, so the student Practice Tests page has plenty to show: thirteen self-test
// quizzes across Mathematics, Science, English, Computer Science, History, Geography and General, and a few past
// attempts for each candidate so "Last score" and "Recent history" have real content.
//
// Additive like the other demo seeds: every row is an upsert keyed on a `demo3_*` id, so it is safe to re-run and never
// deletes anything. It refuses to run against a real database: it only works on the embedded local one (no DATABASE_URL).
//
// Usage (the embedded env file is the dev one that has no DATABASE_URL; stop the dev server first, since the embedded
// database allows one process at a time, then start it again):
//   npx tsx --env-file=<embedded.env> scripts/seed-practice-tests.ts [candidate-email | --all]

if (process.env.DATABASE_URL) {
  console.error("DATABASE_URL is set, so this would write to a real database. This script only runs on the embedded local one. Nothing was changed.");
  process.exit(1);
}

import { db, initDb, answerStore } from "../server/db.ts";
import { DEFAULT_LOCKDOWN } from "../shared/types.ts";
import type { Answer, Attempt, Exam, Question, Registration } from "../shared/types.ts";

const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

await initDb();
const wanted = process.argv.slice(2).find((a) => !a.startsWith("--"))?.toLowerCase();
const candidates = db.data.users.filter((u) => u.role === "candidate");
const picked = wanted ? candidates.filter((u) => u.email.toLowerCase() === wanted) : process.argv.includes("--all") ? candidates : candidates.slice(0, 1);
if (picked.length === 0) {
  console.error(wanted ? `No candidate with email ${wanted}.` : "No candidate account found.");
  process.exit(1);
}
const tenantId = picked[0].tenantId;
const targets = picked.filter((u) => u.tenantId === tenantId);
const lockdown = { ...DEFAULT_LOCKDOWN, webcam: false, faceMonitoring: false };
const sfxFor = (c: (typeof targets)[number]) => (c.id === candidates[0].id ? "" : `_${c.id}`);

type Q = { type: "mcq" | "true_false" | "short"; prompt: string; options?: string[]; correct: string };
const mc = (prompt: string, options: string[], correct: string): Q => ({ type: "mcq", prompt, options, correct });
const tf = (prompt: string, correct: "true" | "false"): Q => ({ type: "true_false", prompt, options: ["true", "false"], correct });
const sh = (prompt: string, correct: string): Q => ({ type: "short", prompt, correct });

interface Spec { key: string; title: string; subject: string; minutes: number; description: string; qs: Q[] }
const SPECS: Spec[] = [
  { key: "alg_drill", title: "Algebra Drill", subject: "Mathematics", minutes: 10, description: "Five quick questions on solving simple equations.",
    qs: [mc("Solve: x + 7 = 12", ["3", "4", "5", "6"], "5"), mc("Solve: 2x = 18", ["6", "8", "9", "12"], "9"), mc("Simplify: 3a + 2a", ["5a", "6a", "5a²", "a"], "5a"), tf("If x = 4, then x² = 16.", "true"), sh("Solve: x − 3 = 10. What is x? (a number)", "13")] },
  { key: "fractions", title: "Fractions & Percentages", subject: "Mathematics", minutes: 10, description: "Convert between fractions, decimals and percentages.",
    qs: [mc("What is 1/2 as a percentage?", ["20%", "25%", "50%", "75%"], "50%"), mc("What is 25% of 80?", ["15", "20", "25", "30"], "20"), tf("3/4 is larger than 2/3.", "true"), mc("What is 0.4 as a fraction?", ["1/4", "2/5", "3/5", "4/5"], "2/5"), sh("What is 10% of 250? (a number)", "25")] },
  { key: "geometry", title: "Geometry Basics", subject: "Mathematics", minutes: 12, description: "Angles, shapes and simple areas.",
    qs: [mc("How many degrees are in a right angle?", ["45", "90", "120", "180"], "90"), mc("The area of a rectangle 5 by 4 is…", ["9", "18", "20", "24"], "20"), tf("A triangle's angles add up to 180°.", "true"), mc("A shape with 6 equal sides is a…", ["Pentagon", "Hexagon", "Octagon", "Square"], "Hexagon"), sh("How many sides does an octagon have? (a number)", "8")] },
  { key: "physics_motion", title: "Physics: Motion & Forces", subject: "Science", minutes: 12, description: "Speed, velocity and Newton's laws.",
    qs: [mc("Speed is distance divided by…", ["Mass", "Time", "Force", "Energy"], "Time"), mc("The unit of force is the…", ["Joule", "Watt", "Newton", "Pascal"], "Newton"), tf("An object at rest stays at rest unless a force acts on it.", "true"), mc("Which has the most kinetic energy?", ["A parked car", "A rolling ball", "A speeding train", "A sleeping cat"], "A speeding train"), sh("What force pulls things towards the Earth? (one word)", "gravity")] },
  { key: "chem_table", title: "Chemistry: The Periodic Table", subject: "Science", minutes: 10, description: "Elements, symbols and groups.",
    qs: [mc("What is the symbol for gold?", ["Go", "Gd", "Au", "Ag"], "Au"), mc("Which gas is most of the air?", ["Oxygen", "Nitrogen", "Carbon dioxide", "Argon"], "Nitrogen"), tf("Noble gases rarely react with other elements.", "true"), mc("The atomic number of hydrogen is…", ["1", "2", "6", "8"], "1"), sh("What is the symbol for iron? (two letters)", "fe")] },
  { key: "bio_cells", title: "Biology: Cells", subject: "Science", minutes: 10, description: "The parts of a cell and what they do.",
    qs: [mc("Which part controls the cell?", ["Cell wall", "Nucleus", "Vacuole", "Membrane"], "Nucleus"), mc("Plant cells have a rigid outer…", ["Cell wall", "Skin", "Shell", "Scale"], "Cell wall"), tf("Mitochondria release energy for the cell.", "true"), mc("Photosynthesis happens in the…", ["Nucleus", "Chloroplast", "Ribosome", "Mitochondrion"], "Chloroplast"), sh("What do we call the basic unit of life? (one word)", "cell")] },
  { key: "grammar", title: "Grammar Practice", subject: "English", minutes: 10, description: "Tenses, plurals and punctuation.",
    qs: [mc("Choose the correct sentence.", ["They was late.", "They were late.", "They is late.", "They be late."], "They were late."), mc("The plural of 'mouse' is…", ["Mouses", "Mice", "Mices", "Mouse"], "Mice"), tf("A full stop ends a statement.", "true"), mc("Which word is an adjective?", ["Quickly", "Bright", "Run", "Under"], "Bright"), sh("What is the past tense of 'eat'? (one word)", "ate")] },
  { key: "vocab", title: "Vocabulary Builder", subject: "English", minutes: 8, description: "Meanings and opposites of common words.",
    qs: [mc("Another word for 'happy' is…", ["Sad", "Joyful", "Angry", "Tired"], "Joyful"), mc("The opposite of 'ancient' is…", ["Old", "Modern", "Large", "Silent"], "Modern"), tf("'Brief' means the same as 'short'.", "true"), mc("To 'conceal' means to…", ["Show", "Hide", "Break", "Find"], "Hide"), sh("What is the opposite of 'generous'? (one word)", "selfish")] },
  { key: "js_basics", title: "JavaScript Basics Drill", subject: "Computer Science", minutes: 12, description: "Variables, functions and arrays.",
    qs: [mc("Which keyword declares a constant?", ["var", "let", "const", "def"], "const"), mc("What does `[1, 2, 3].length` return?", ["2", "3", "4", "undefined"], "3"), tf("`===` compares value and type.", "true"), mc("Which method adds an item to the end of an array?", ["push", "pop", "shift", "slice"], "push"), sh("What does `typeof 42` return? (one word)", "number")] },
  { key: "sql_joins", title: "SQL Joins Drill", subject: "Computer Science", minutes: 12, description: "INNER, LEFT and RIGHT joins.",
    qs: [mc("Which join returns only matching rows from both tables?", ["INNER JOIN", "LEFT JOIN", "FULL JOIN", "CROSS JOIN"], "INNER JOIN"), mc("A LEFT JOIN keeps every row from the…", ["Right table", "Left table", "Both tables", "Neither table"], "Left table"), tf("A primary key can contain duplicate values.", "false"), mc("Which clause filters rows?", ["SELECT", "FROM", "WHERE", "ORDER BY"], "WHERE"), sh("Which keyword sorts the results? (two words)", "order by")] },
  { key: "history_ancient", title: "Ancient Civilisations", subject: "History", minutes: 10, description: "Egypt, Greece and Rome.",
    qs: [mc("Which river was central to ancient Egypt?", ["Nile", "Amazon", "Danube", "Thames"], "Nile"), mc("Where were the first Olympic Games held?", ["Rome", "Athens", "Olympia", "Sparta"], "Olympia"), tf("Julius Caesar was a Roman leader.", "true"), mc("The Colosseum is in…", ["Athens", "Rome", "Cairo", "Paris"], "Rome"), sh("What did ancient Egyptians build as tombs for pharaohs? (one word)", "pyramids")] },
  { key: "geo_capitals", title: "World Capitals", subject: "Geography", minutes: 8, description: "Match countries to their capital cities.",
    qs: [mc("The capital of Ghana is…", ["Kumasi", "Accra", "Tamale", "Takoradi"], "Accra"), mc("The capital of Japan is…", ["Osaka", "Kyoto", "Tokyo", "Nagoya"], "Tokyo"), tf("Canberra is the capital of Australia.", "true"), mc("The capital of Brazil is…", ["Rio de Janeiro", "São Paulo", "Brasília", "Salvador"], "Brasília"), sh("What is the capital of Egypt? (one word)", "cairo")] },
  { key: "gk_mixed", title: "General Knowledge Mix", subject: "General", minutes: 10, description: "A little of everything.",
    qs: [mc("How many continents are there?", ["5", "6", "7", "8"], "7"), mc("Which planet is known as the Red Planet?", ["Venus", "Mars", "Jupiter", "Mercury"], "Mars"), tf("A leap year has 366 days.", "true"), mc("What is the largest ocean?", ["Atlantic", "Indian", "Arctic", "Pacific"], "Pacific"), sh("How many days are in a week? (a number)", "7")] },
];
// Past attempts to show in "Last score" and "Recent history": how many of the five were right, and how long ago.
const PAST: Record<string, { right: number; daysAgo: number }> = {
  alg_drill: { right: 4, daysAgo: 1 }, fractions: { right: 3, daysAgo: 2 }, physics_motion: { right: 2, daysAgo: 3 },
  grammar: { right: 5, daysAgo: 4 }, js_basics: { right: 4, daysAgo: 5 }, geo_capitals: { right: 3, daysAgo: 6 },
};

const exams: Exam[] = [], questions: Question[] = [], registrations: Registration[] = [], attempts: Attempt[] = [], answers: Answer[] = [];

for (const s of SPECS) {
  const examId = `demo3_${s.key}`;
  exams.push({
    id: examId, tenantId, practice: true, proctored: false, status: "published", enrollment: "open", lockdown, shuffleQuestions: true, shuffleOptions: true, createdAt: iso(-15 * DAY),
    title: s.title, code: `PRAC-${s.key.toUpperCase().slice(0, 8)}`, subject: s.subject, description: s.description, durationMinutes: s.minutes, passingScore: 50,
    availableFrom: null, availableUntil: null,
  } as Exam);
  const qs = s.qs.map((q, i) => ({
    id: `demo3_q_${s.key}_${i + 1}`, examId, tenantId, type: q.type, prompt: q.prompt, ...(q.options ? { options: q.options } : {}), correctAnswer: q.correct, points: 20,
  }) as Question);
  questions.push(...qs);

  const past = PAST[s.key];
  if (!past) continue;
  for (const candidate of targets) {
    const sfx = sfxFor(candidate);
    const regId = `demo3_reg_${s.key}${sfx}`;
    const startedMs = -past.daysAgo * DAY;
    registrations.push({ id: regId, tenantId, examId, candidateId: candidate.id, status: "submitted", approval: "confirmed", scheduledStart: null, systemCheckPassed: true, createdAt: iso(startedMs - 3_600_000) } as Registration);
    const attemptId = `demo3_attempt_${s.key}${sfx}`;
    const score = past.right * 20;
    attempts.push({
      id: attemptId, tenantId, registrationId: regId, examId, candidateId: candidate.id,
      startedAt: iso(startedMs), submittedAt: iso(startedMs + Math.round(s.minutes * 0.8) * 60_000), durationMinutes: s.minutes,
      score, rawScore: score, passed: score >= 50, status: "submitted", gradingStatus: "auto_graded", releasedAt: iso(startedMs + Math.round(s.minutes * 0.8) * 60_000),
      questionIds: qs.map((q) => q.id),
    } as Attempt);
    qs.forEach((q, i) => {
      const right = i < past.right;
      const wrong = q.type === "mcq" ? (q.options!.find((o) => o !== q.correctAnswer) ?? "") : q.type === "true_false" ? (q.correctAnswer === "true" ? "false" : "true") : "not sure";
      answers.push({ id: `demo3_ans_${s.key}_${i + 1}${sfx}`, attemptId, questionId: q.id, value: right ? String(q.correctAnswer) : wrong, correct: right, awardedPoints: right ? q.points : 0, gradedBy: "auto" } as Answer);
    });
  }
}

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
// The API creates a registration the first time a student opens the Practice page, so one may already exist under a random id.
// /api/practice uses the first match, so drop those before inserting ours.
for (const r of registrations) {
  const dupes = db.data.registrations.filter((x) => x.candidateId === r.candidateId && x.examId === r.examId && x.id !== r.id);
  for (const d of dupes) await db.remove("registrations", d.id);
  db.data.registrations = db.data.registrations.filter((x) => !dupes.includes(x));
}
await put("registrations", registrations);
await put("attempts", attempts);
for (const a of answers) await answerStore.upsert(a);

console.log(`Practice tests written for: ${targets.map((c) => `${c.name} <${c.email}>`).join(", ")}`);
console.log(`  ${exams.length} practice tests, ${questions.length} questions, ${attempts.length} past attempts.`);
process.exit(0);
