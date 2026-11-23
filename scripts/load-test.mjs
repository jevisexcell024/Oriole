#!/usr/bin/env node
// Load test — simulates N concurrent students taking an exam at the same time,
// polling /api/attempts/:id/control every 3.5s (matching the real client's
// polling interval) and periodically saving an answer, to get an actual
// measured capacity number instead of an unverified assumption.
//
// Usage:
//   node scripts/load-test.mjs [--proctored] [--students=500] [--duration=90] [--base=http://localhost:8787]
//
// Requires: the dev server running locally (`npm run dev:api` or `npm run dev`)
// with the seeded admin account (npm run seed, or ADMIN_EMAIL/ADMIN_PASSWORD env
// vars matching this script's constants below).
//
// SAFETY: refuses to run against anything that isn't localhost/127.0.0.1 — this
// creates real load and real database rows; never point it at a real, shared,
// or production server.

import http from "node:http";
import https from "node:https";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
  }),
);

const BASE = args.base || "http://localhost:8787";
const STUDENTS = Number(args.students || 500);
const DURATION_S = Number(args.duration || 90);
// Spread student logins across this many seconds instead of firing all at once
// (simulates students trickling into check-in over a window rather than
// everyone clicking "Start Exam" in the same instant). 0 = original behavior.
const STAGGER_S = Number(args.stagger || 0);
// --proctored: also simulate webcam proctoring. Each student uploads a ~12KB JPEG data URL
// to /snapshot every ~30s (what the real client does), the heaviest write path on exam day.
// --snapshot-every=<seconds> shortens the interval to stress-test beyond real-life load.
const PROCTORED = args.proctored === "true";
const SNAPSHOT_INTERVAL_MS = Number(args["snapshot-every"] || 30) * 1000;
const FAKE_FRAME = "data:image/jpeg;base64," + Buffer.alloc(9000, 7).toString("base64");
const POLL_INTERVAL_MS = 3500;
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@orcalis.dev";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "password123";

const parsedBase = new URL(BASE);
if (!["http:", "https:"].includes(parsedBase.protocol) || !["localhost", "127.0.0.1"].includes(parsedBase.hostname)) {
  throw new Error("The load test requires a disposable loopback deployment.");
}
const QUESTIONS = Number(args.questions || 50);
const MONITORS = Number(args.monitors || 0);
if (!Number.isInteger(STUDENTS) || STUDENTS < 1 || STUDENTS > 1000 ||
    !Number.isInteger(QUESTIONS) || QUESTIONS < 1 || QUESTIONS > 200 ||
    !Number.isInteger(MONITORS) || MONITORS < 0 || MONITORS > 20 ||
    !Number.isFinite(DURATION_S) || DURATION_S < 0 || !Number.isFinite(STAGGER_S) || STAGGER_S < 0) {
  throw new Error("Invalid student, question, monitor or timing options.");
}
const transport = parsedBase.protocol === "https:" ? https : http;
// Proctor polls are farther apart than the HTTP server's idle keep-alive
// window. Retire idle test sockets first to avoid racing the server's close.
const agent = new transport.Agent({ keepAlive: true, maxSockets: STUDENTS + 50, timeout: 4000 });

// ---- Minimal per-virtual-student HTTP client with a manual cookie jar ----
class Session {
  constructor() { this.cookie = ""; }
  request(method, path, body, timeoutMs = 25000) {
    return new Promise((resolve) => {
      const start = performance.now();
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const headers = { "Content-Type": "application/json" };
      if (payload) headers["Content-Length"] = Buffer.byteLength(payload);
      if (this.cookie) headers.Cookie = this.cookie;
      const req = transport.request(
        { hostname: parsedBase.hostname, port: parsedBase.port, path, method, headers, agent, timeout: timeoutMs },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const ms = performance.now() - start;
            const setCookie = res.headers["set-cookie"];
            if (setCookie?.length) this.cookie = setCookie[0].split(";")[0];
            let json = null;
            try { json = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not JSON, fine for some endpoints */ }
            resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, ms, json });
          });
        },
      );
      req.on("timeout", () => { req.destroy(); resolve({ ok: false, ms: performance.now() - start, json: null, error: "timeout" }); });
      req.on("error", (e) => resolve({ ok: false, ms: performance.now() - start, json: null, error: String(e?.message ?? e) }));
      if (payload) req.write(payload);
      req.end();
    });
  }
}

// ---- Metrics ----
const metrics = { control: [], answer: [], login: [], listing: [], checkin: [], start: [], snapshot: [], monitor: [], submit: [], verify: [] };
const errors = [];
function record(bucket, ms, ok, note) {
  metrics[bucket].push(ms);
  if (!ok) errors.push({ bucket, ms: Math.round(ms), note, at: new Date().toISOString() });
}
function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}
function summarize(name, arr) {
  if (!arr.length) return `  ${name}: no samples`;
  const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
  return `  ${name}: n=${arr.length}  avg=${avg.toFixed(0)}ms  p50=${percentile(arr, 0.5).toFixed(0)}ms  p95=${percentile(arr, 0.95).toFixed(0)}ms  p99=${percentile(arr, 0.99).toFixed(0)}ms  max=${Math.max(...arr).toFixed(0)}ms`;
}

// ---- Setup: create a disposable exam + N candidate accounts via the real API ----
async function setup() {
  const admin = new Session();
  const login = await admin.request("POST", "/api/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  if (!login.ok) {
    throw new Error(`Admin login failed (status ${login.status}). Run "npm run seed" first, or set ADMIN_EMAIL/ADMIN_PASSWORD env vars to match your dev admin account.`);
  }

  console.log("Enabling auto-confirm enrollment (so candidates don't need manual approval)...");
  await requireOk(admin.request("PATCH", "/api/admin/settings", { autoConfirmEnrollment: true }), "Enable auto-confirm");

  console.log("Creating a disposable load-test exam...");
  const examRes = await admin.request("POST", "/api/admin/exams", { title: "Load Test Exam (auto-generated, safe to delete)", code: `LOADTEST-${Date.now()}` });
  if (!examRes.ok) throw new Error(`Exam creation failed: ${JSON.stringify(examRes.json)}`);
  const examId = examRes.json.exam.id;
  await requireOk(admin.request("PATCH", `/api/admin/exams/${examId}`, {
    proctored: PROCTORED,
    durationMinutes: Math.max(60, Math.ceil((DURATION_S + STAGGER_S) / 60) + 5),
    passingScore: 1,
  }), "Configure exam");

  const questionIds = [];
  for (let i = 0; i < QUESTIONS; i++) {
    const qRes = await requireOk(admin.request("POST", `/api/admin/exams/${examId}/questions`, { type: "mcq" }), "Create question");
    const questionId = qRes.json.question.id;
    await requireOk(admin.request("PATCH", `/api/admin/questions/${questionId}`, {
      prompt: `Load-test question ${i + 1}`, options: ["A", "B", "C", "D"], correctAnswer: "A", points: 1,
    }), "Set question");
    questionIds.push(questionId);
  }

  const pubRes = await admin.request("POST", `/api/admin/exams/${examId}/publish`, { publish: true });
  if (!pubRes.ok) throw new Error(`Publish failed: ${JSON.stringify(pubRes.json)}`);
  console.log(`Exam published: ${examId}`);

  console.log(`Creating ${STUDENTS} disposable candidate accounts...`);
  const stamp = Date.now();
  const rows = Array.from({ length: STUDENTS }, (_, i) => ({ name: `Load Test Student ${i}`, email: `loadtest${stamp}_${i}@test.local` }));
  const bulkRes = await requireOk(admin.request("POST", "/api/admin/candidates/bulk", { rows }, 300000), "Create roster");
  if (bulkRes.json?.created?.length !== STUDENTS) throw new Error("Did not create the full roster.");
  return { examId, questionIds, candidates: bulkRes.json.created, admin };
}

async function requireOk(request, context) {
  const res = await request;
  if (!res.ok) throw new Error(`${context}: ${res.status ?? res.error}`);
  return res;
}

async function measured(bucket, request, validate = (res) => res.ok) {
  const res = await request;
  const ok = validate(res);
  record(bucket, res.ms, ok, ok ? undefined : `${bucket}: ${res.status ?? res.error}`);
  return ok ? res.json : null;
}

async function runStudent(cred, examId, questionIds, stopAt, startDelayMs = 0) {
  await new Promise((r) => setTimeout(r, startDelayMs));
  const s = new Session();
  const login = await measured("login", s.request("POST", "/api/auth/login",
    { email: cred.email, password: cred.tempPassword, portal: "student" }), (res) => res.ok && Boolean(res.json?.user));
  if (!login) return null;
  const exams = await measured("listing", s.request("GET", "/api/exams"),
    (res) => res.ok && Boolean(res.json?.items?.some((it) => it.exam.id === examId)));
  if (!exams) return null;
  const item = exams.items.find((it) => it.exam.id === examId);
  const registrationId = item.registration.id;
  if (!await measured("checkin", s.request("POST", `/api/registrations/${registrationId}/checkin`,
    { accepted: true, examCode: item.exam.code, ...(PROCTORED ? { verificationPhoto: FAKE_FRAME } : {}) }))) return null;
  const start = await measured("start", s.request("POST", "/api/attempts", { registrationId }),
    (res) => res.ok && Boolean(res.json?.attempt?.id));
  if (!start) return null;

  const attemptId = start.attempt.id;
  // Spread out normal answering; if the scenario is short, finish saving all
  // questions before submitting so the full grading write is exercised.
  let answered = 0;
  let lastSnapAt = Date.now() - Math.random() * SNAPSHOT_INTERVAL_MS;
  do {
    const loopStartedAt = Date.now();
    await measured("control", s.request("GET", `/api/attempts/${attemptId}/control`));
    const left = stopAt - Date.now();
    const batch = left <= 0 ? questionIds.length : Math.ceil((questionIds.length - answered) / Math.max(1, left / POLL_INTERVAL_MS));
    for (const questionId of questionIds.slice(answered, answered + batch)) {
      await measured("answer", s.request("POST", `/api/attempts/${attemptId}/answer`, { questionId, value: "A" }));
      answered++;
    }
    if (PROCTORED && Date.now() - lastSnapAt >= SNAPSHOT_INTERVAL_MS) {
      await measured("snapshot", s.request("POST", `/api/attempts/${attemptId}/snapshot`, { image: FAKE_FRAME }));
      lastSnapAt = Date.now();
    }
    if (Date.now() < stopAt) await new Promise((r) => setTimeout(r, Math.max(0, Math.min(stopAt - Date.now(), POLL_INTERVAL_MS - (Date.now() - loopStartedAt)))));
  } while (Date.now() < stopAt || answered < questionIds.length);
  const result = await measured("submit", s.request("POST", `/api/attempts/${attemptId}/submit`),
    (res) => res.ok && res.json?.attempt?.status === "submitted" && res.json.attempt.score === 100);
  return result ? attemptId : null;
}

// ---- Main ----
async function main() {
  const staggerNote = STAGGER_S > 0 ? `, logins staggered over ${STAGGER_S}s` : ", all logins fired at once";
  console.log(`\nLoad test: ${STUDENTS} concurrent students, ${DURATION_S}s sustained${staggerNote}, against ${BASE}\n`);

  const { examId, questionIds, candidates, admin } = await setup();
  console.log(`Starting ${candidates.length} students with ${questionIds.length} questions each and ${MONITORS} monitors...`);
  const stopAt = Date.now() + (DURATION_S + STAGGER_S) * 1000;
  const t0 = performance.now();
  let finished = false;
  const monitors = Array.from({ length: MONITORS }, async (_, i) => {
    let poll = i;
    while (!finished) {
      await measured("monitor", admin.request("GET", poll++ % 4 === 0 ? "/api/admin/live" : "/api/admin/live?snapshots=0"));
      if (!finished) await new Promise((r) => setTimeout(r, 6000));
    }
  });
  const attempts = await Promise.all(candidates.map(async (c, i) => {
    try {
      return await runStudent(c, examId, questionIds, stopAt, Math.floor((i / candidates.length) * STAGGER_S * 1000));
    } catch (error) {
      errors.push({ bucket: "student", note: String(error) });
      return null;
    }
  }));
  finished = true;
  await Promise.all(monitors);
  const submitted = attempts.filter(Boolean);
  // The staff detail joins the persisted answer rows. Verify every row, using
  // bounded concurrency so this post-run read does not affect the timing run.
  for (let i = 0; i < submitted.length; i += 10) {
    await Promise.all(submitted.slice(i, i + 10).map((id) => measured("verify", admin.request("GET", `/api/admin/attempts/${id}`),
      (res) => res.ok && res.json?.attempt?.status === "submitted" &&
        res.json?.review?.length === questionIds.length &&
        res.json.review.every((answer) => answer.answerId && answer.correct && answer.awardedPoints === 1))));
  }
  if (submitted.length !== STUDENTS || errors.length) process.exitCode = 1;
  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);

  console.log(`\n=== Results (${elapsed}s elapsed, exam ${examId}) ===\n`);
  for (const [name, samples] of Object.entries(metrics)) {
    if (samples.length || !["snapshot", "monitor"].includes(name)) console.log(summarize(name, samples));
  }
  console.log(`  Submitted: ${submitted.length}/${STUDENTS} | errors: ${errors.length}`);
  if (errors.length) {
    console.log("\n  First 10 errors:");
    for (const e of errors.slice(0, 10)) console.log(`    [${e.at}] ${e.bucket}: ${e.note}`);
  }
  console.log(`\n  Cleanup: this created exam "${examId}" and ${candidates.length} test candidates — delete them via the admin UI or API when done.\n`);
}

main().catch((e) => { console.error("Load test failed:", e); process.exit(1); });
