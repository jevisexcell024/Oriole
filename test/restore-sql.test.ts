import { describe, it, expect, beforeAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { buildRestoreSql } from "../server/restoreSql.ts";

const T = "SCHOOL1";
const plainTables = ["users", "exams", "questions", "registrations", "attempts", "certificates", "regrade_requests", "books", "reading_progress", "resource_versions", "resource_bookmarks", "resource_ratings", "resource_download_logs", "announcements", "announcement_reads", "class_groups"];

// One in-memory database for the whole file (starting one takes a few seconds, and the full test run is busy); each test
// starts from empty tables.
let shared: PGlite;
beforeAll(async () => { shared = new PGlite(); await shared.waitReady; }, 120_000);

async function freshDb() {
  const pg = shared;
  for (const t of [...plainTables, "answers", "proctor_events", "geofence_logs", "media_assets", "snapshots"]) await pg.exec(`drop table if exists ${t};`);
  for (const t of plainTables) await pg.exec(`create table ${t} (id text primary key, doc jsonb not null);`);
  await pg.exec("create table answers (id text primary key, attempt_id text, doc jsonb not null, tenant_id text);");
  await pg.exec("create table proctor_events (id text primary key, attempt_id text, severity text, at text, doc jsonb not null, tenant_id text);");
  await pg.exec("create table geofence_logs (id text primary key, registration_id text, attempt_id text, at text, doc jsonb not null, tenant_id text);");
  await pg.exec("create table media_assets (id text primary key, exam_id text, at text, doc jsonb not null, tenant_id text);");
  await pg.exec("create table snapshots (id text primary key, attempt_id text, at text, doc jsonb not null, tenant_id text);");
  return pg;
}
const count = async (pg: PGlite, table: string) => Number(((await pg.query<{ n: string }>(`select count(*)::text as n from ${table}`)).rows[0]).n);

// A small school as it was in the backup: two students, an exam with questions, one sitting with answers, and some other bits.
// A student whose name has a quote in it, and an answer with a backslash and a dollar sign, to prove the escaping holds.
const backup = {
  users: [
    { id: "u_ama", tenantId: T, role: "candidate", email: "Ama@School.edu", name: "Ama O'Neil" },
    { id: "u_kofi", tenantId: T, role: "candidate", email: "kofi@school.edu", name: "Kofi" },
    { id: "u_admin", tenantId: T, role: "admin", email: "admin@school.edu", name: "Admin" },
    { id: "u_other", tenantId: "OTHER", role: "candidate", email: "other@else.edu", name: "Other school" },
  ],
  exams: [{ id: "e1", tenantId: T, title: "Maths" }, { id: "e_other", tenantId: "OTHER", title: "Not ours" }],
  questions: [{ id: "q1", examId: "e1", tenantId: T, prompt: "2+2" }, { id: "q_other", examId: "e_other", tenantId: "OTHER", prompt: "x" }],
  registrations: [{ id: "r1", tenantId: T, examId: "e1", candidateId: "u_ama" }, { id: "r2", tenantId: T, examId: "e1", candidateId: "u_kofi" }],
  attempts: [{ id: "a1", tenantId: T, examId: "e1", candidateId: "u_ama", registrationId: "r1", score: 80 }],
  answers: [{ id: "an1", attemptId: "a1", questionId: "q1", value: "4 \\ $bk$ done" }, { id: "an_other", attemptId: "a_other", questionId: "q_other", value: "x" }],
  certificates: [{ id: "c1", tenantId: T, attemptId: "a1", candidateId: "u_ama" }],
  proctor_events: [{ id: "p1", attemptId: "a1", severity: "low", at: "2026-11-01T10:00:00Z" }],
  announcements: [{ id: "n1", tenantId: T, title: "Hello" }],
  announcementReads: [{ id: "nr1", announcementId: "n1", candidateId: "u_kofi" }],
  classes: [{ id: "cl1", tenantId: T, name: "Class A" }],
};

describe("restore SQL for a deleted school", { timeout: 60_000 }, () => {
  it("brings back only that school's students and what hangs off them, and not the other school or the admin", async () => {
    const r = buildRestoreSql(backup, { tenantId: T });
    expect(r.students).toBe(2);
    const pg = await freshDb();
    for (const f of r.files) await pg.exec(f.sql);
    expect(await count(pg, "users")).toBe(2);                                   // Ama and Kofi, not the admin and not the other school
    expect((await pg.query<{ name: string }>("select doc->>'name' as name from users where id = 'u_ama'")).rows[0].name).toBe("Ama O'Neil");
    expect(await count(pg, "exams")).toBe(1);
    expect(await count(pg, "questions")).toBe(1);
    expect(await count(pg, "registrations")).toBe(2);
    expect(await count(pg, "attempts")).toBe(1);
    expect(await count(pg, "answers")).toBe(1);                                 // the other school's answer is left out
    expect((await pg.query<{ v: string; t: string; a: string }>("select doc->>'value' as v, tenant_id as t, attempt_id as a from answers")).rows[0]).toEqual({ v: "4 \\ $bk$ done", t: T, a: "a1" });
    expect(await count(pg, "certificates")).toBe(1);
    expect(await count(pg, "proctor_events")).toBe(1);
    expect(await count(pg, "announcements")).toBe(1);
    expect(await count(pg, "announcement_reads")).toBe(1);
    expect(await count(pg, "class_groups")).toBe(1);
  });

  it("changes nothing when run a second time", async () => {
    const r = buildRestoreSql(backup, { tenantId: T });
    const pg = await freshDb();
    for (const f of r.files) await pg.exec(f.sql);
    for (const f of r.files) await pg.exec(f.sql);
    expect(await count(pg, "users")).toBe(2);
    expect(await count(pg, "attempts")).toBe(1);
    expect(await count(pg, "answers")).toBe(1);
  });

  it("leaves an existing row alone and does not duplicate a student who signed in again with a new account", async () => {
    const r = buildRestoreSql(backup, { tenantId: T });
    const pg = await freshDb();
    // After the delete, Ama signed in again (same e-mail, different case), so she has a new account. An exam of the same id was also made again.
    await pg.query("insert into users(id, doc) values ('u_ama_new', $1::jsonb)", [JSON.stringify({ id: "u_ama_new", tenantId: T, role: "candidate", email: "ama@school.edu", name: "Ama (new)" })]);
    await pg.query("insert into exams(id, doc) values ('e1', $1::jsonb)", [JSON.stringify({ id: "e1", tenantId: T, title: "Rewritten since" })]);
    for (const f of r.files) await pg.exec(f.sql);
    expect(await count(pg, "users")).toBe(2);                                   // new Ama + restored Kofi: no second Ama
    expect((await pg.query("select 1 from users where id = 'u_ama'")).rows.length).toBe(0);
    expect((await pg.query<{ t: string }>("select doc->>'title' as t from exams where id = 'e1'")).rows[0].t).toBe("Rewritten since"); // not overwritten
    // Her old results now belong to her new account.
    expect((await pg.query<{ c: string }>("select doc->>'candidateId' as c from attempts where id = 'a1'")).rows[0].c).toBe("u_ama_new");
    expect((await pg.query<{ c: string }>("select doc->>'candidateId' as c from registrations where id = 'r1'")).rows[0].c).toBe("u_ama_new");
    expect((await pg.query<{ c: string }>("select doc->>'candidateId' as c from certificates where id = 'c1'")).rows[0].c).toBe("u_ama_new");
    // Kofi has no new account, so he is restored as he was.
    expect((await pg.query<{ c: string }>("select doc->>'candidateId' as c from registrations where id = 'r2'")).rows[0].c).toBe("u_kofi");
  });

  it("splits a big restore into several files that each work on their own", async () => {
    const r = buildRestoreSql(backup, { tenantId: T, maxFileBytes: 600 });
    expect(r.files.length).toBeGreaterThan(2);
    const pg = await freshDb();
    for (const f of r.files) await pg.exec(f.sql);
    expect(await count(pg, "users")).toBe(2);
    expect(await count(pg, "answers")).toBe(1);
    expect((await pg.query<{ c: string }>("select doc->>'candidateId' as c from attempts where id = 'a1'")).rows[0].c).toBe("u_ama");
  });

  it("with a newer backup, brings the earlier restore up to date and adds what is new, but never replaces a student account", async () => {
    const pg = await freshDb();
    for (const f of buildRestoreSql(backup, { tenantId: T }).files) await pg.exec(f.sql);
    // A student changed their password after the first restore.
    await pg.query("update users set doc = jsonb_set(doc, '{passwordHash}', '\"changed-since\"') where id = 'u_kofi'");

    // The newer backup: the sitting was still open in the older one and has finished since; the exam was renamed; a new
    // student, sitting and answer exist; and the older student record has the old password again.
    const newer = {
      ...backup,
      users: [...backup.users, { id: "u_new", tenantId: T, role: "candidate", email: "new@school.edu", name: "New student" }]
        .map((u) => (u.id === "u_kofi" ? { ...u, passwordHash: "from-backup" } : u)),
      exams: [{ id: "e1", tenantId: T, title: "Maths (final)" }],
      attempts: [{ id: "a1", tenantId: T, examId: "e1", candidateId: "u_ama", registrationId: "r1", score: 95 }, { id: "a2", tenantId: T, examId: "e1", candidateId: "u_new", registrationId: "r3", score: 60 }],
      answers: [{ id: "an1", attemptId: "a1", questionId: "q1", value: "4" }, { id: "an2", attemptId: "a2", questionId: "q1", value: "5" }],
    };
    for (const f of buildRestoreSql(newer, { tenantId: T, newer: true }).files) await pg.exec(f.sql);

    expect((await pg.query<{ t: string }>("select doc->>'title' as t from exams where id = 'e1'")).rows[0].t).toBe("Maths (final)");
    expect((await pg.query<{ s: string }>("select doc->>'score' as s from attempts where id = 'a1'")).rows[0].s).toBe("95");
    expect(await count(pg, "attempts")).toBe(2);
    expect(await count(pg, "answers")).toBe(2);
    expect((await pg.query<{ v: string }>("select doc->>'value' as v from answers where id = 'an1'")).rows[0].v).toBe("4");
    expect((await pg.query("select 1 from users where id = 'u_new'")).rows.length).toBe(1);
    expect((await pg.query<{ p: string }>("select doc->>'passwordHash' as p from users where id = 'u_kofi'")).rows[0].p).toBe("changed-since");
  });

  it("says so when the backup has nothing for that school", () => {
    expect(buildRestoreSql(backup, { tenantId: "NOPE" }).files).toEqual([]);
  });
});
