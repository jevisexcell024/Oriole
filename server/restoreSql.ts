// Builds SQL that puts one school's students, exams and everything attached to them back into the live database, from one of
// the app's own backup files (orcalis-backup-….json.gz). The SQL is meant to be pasted or uploaded in phpPgAdmin.
//
// It only ever ADDS. Every insert is "on conflict do nothing", so a row that already exists is left exactly as it is, and
// running the same files twice changes nothing the second time. It never deletes or updates anything.
//
// What it brings back is what the school "delete everything" script removed: the students, exams, questions, registrations,
// sittings (attempts) and their answers, certificates, regrade requests, proctoring events, location logs, exam media, the
// library (books, reading progress, bookmarks, ratings, downloads), announcements and who read them, and classes. It leaves
// sign-in sessions alone (students just sign in again). Webcam snapshots are only restored if the backup kept them, and the
// app's backups leave them out by default.
//
// Students who signed in again after the delete (a new account with the same e-mail) are not duplicated: the old account is
// skipped, and the old results are attached to the new account instead.
//
// For a second, more recent backup, pass `newer: true`: rows that came back from the older backup are then brought up to date
// from the newer one (everything except the student accounts themselves), and anything new in it is added.

export interface RestoreFile { name: string; sql: string; rows: number }
export interface RestoreResult { files: RestoreFile[]; counts: Record<string, number>; students: number; takenAt?: string }

type Doc = Record<string, any>;
type Data = Record<string, Doc[] | undefined>;

/** The SQL text for a string value: single quotes doubled. */
const q = (s: string) => `'${String(s).replace(/'/g, "''")}'`;

/** A jsonb value written between dollar signs, so quotes and backslashes inside need no escaping. The tag is chosen so that it
 *  can't appear inside the text. */
function jsonb(doc: unknown): string {
  const text = JSON.stringify(doc);
  let tag = "bk";
  while (text.includes(`$${tag}$`)) tag += "x";
  return `$${tag}$${text}$${tag}$::jsonb`;
}

const rowsOf = (data: Data, key: string): Doc[] => (Array.isArray(data[key]) ? (data[key] as Doc[]) : []);

export function buildRestoreSql(data: Data, opts: { tenantId: string; maxFileBytes?: number; takenAt?: string; newer?: boolean }): RestoreResult {
  const T = opts.tenantId;
  const maxBytes = opts.maxFileBytes ?? 1_500_000;
  // Normally a row that already exists is left exactly as it is. With `newer` (the backup is more recent than what was restored
  // before), the backup's copy replaces the existing one, so a sitting that was still open in the older backup arrives finished,
  // an exam edited since arrives edited, and so on. Student accounts are never replaced: a password changed since stays changed.
  const onConflict = (cols: string[] = []) => opts.newer
    ? `on conflict (id) do update set doc = excluded.doc${cols.map((c) => `, ${c} = excluded.${c}`).join("")}`
    : "on conflict (id) do nothing";

  const students = rowsOf(data, "users").filter((u) => u.tenantId === T && u.role === "candidate");
  const studentIds = new Set(students.map((s) => String(s.id)));
  const exams = rowsOf(data, "exams").filter((e) => e.tenantId === T);
  const examIds = new Set(exams.map((e) => String(e.id)));
  const attempts = rowsOf(data, "attempts").filter((a) => a.tenantId === T || studentIds.has(a.candidateId) || examIds.has(a.examId));
  const attemptIds = new Set(attempts.map((a) => String(a.id)));
  const regs = rowsOf(data, "registrations").filter((r) => r.tenantId === T || studentIds.has(r.candidateId) || examIds.has(r.examId));
  const regIds = new Set(regs.map((r) => String(r.id)));
  const books = rowsOf(data, "books").filter((b) => b.tenantId === T);
  const bookIds = new Set(books.map((b) => String(b.id)));
  const announcements = rowsOf(data, "announcements").filter((a) => a.tenantId === T);
  const annIds = new Set(announcements.map((a) => String(a.id)));

  const ofStudentOrBook = (d: Doc) => bookIds.has(d.bookId) || studentIds.has(d.candidateId) || d.tenantId === T;

  /** A row of a plain (id, doc) table. If it names one of the students (candidateId), the id is looked up in idmap, so it lands on
   *  the student's new account if they have one. */
  const plain = (table: string, d: Doc): string => {
    const id = q(String(d.id));
    if (typeof d.candidateId === "string" && studentIds.has(d.candidateId)) {
      const old = q(d.candidateId);
      return `insert into ${table}(id, doc) select ${id}, jsonb_set(${jsonb(d)}, '{candidateId}', to_jsonb(coalesce((select new_id from idmap where old_id = ${old}), ${old}))) ${onConflict()};`;
    }
    return `insert into ${table}(id, doc) values (${id}, ${jsonb(d)}) ${onConflict()};`;
  };
  /** A row of one of the side tables, which have their own columns beside id and doc, and always a tenant_id. */
  const side = (table: string, cols: string[], values: (string | null | undefined)[], d: Doc): string => {
    const vals = values.map((v) => (v == null ? "null" : q(v))).join(", ");
    return `insert into ${table}(id, ${cols.join(", ")}, doc, tenant_id) values (${q(String(d.id))}, ${vals}, ${jsonb(d)}, ${q(T)}) ${onConflict([...cols, "tenant_id"])};`;
  };

  // [label, statements]. Students come first, in their own special form, since everything else hangs off them.
  const groups: { label: string; stmts: string[] }[] = [];
  const add = (label: string, stmts: string[]) => { groups.push({ label, stmts }); };

  add("students", students.map((s) => {
    const email = String(s.email ?? "").toLowerCase();
    // Skipped when that e-mail already has an account (the student signed in again after the delete): they keep the new one.
    return `insert into users(id, doc) select ${q(String(s.id))}, ${jsonb(s)} where not exists (select 1 from users x where x.id = ${q(String(s.id))} or (${q(email)} <> '' and lower(x.doc->>'email') = ${q(email)}));`;
  }));
  add("exams", exams.map((d) => plain("exams", d)));
  add("questions", rowsOf(data, "questions").filter((d) => d.tenantId === T || examIds.has(d.examId)).map((d) => plain("questions", d)));
  add("registrations", regs.map((d) => plain("registrations", d)));
  add("attempts", attempts.map((d) => plain("attempts", d)));
  add("answers", rowsOf(data, "answers").filter((d) => attemptIds.has(d.attemptId)).map((d) => side("answers", ["attempt_id"], [d.attemptId], d)));
  add("certificates", rowsOf(data, "certificates").filter((d) => attemptIds.has(d.attemptId) || studentIds.has(d.candidateId) || d.tenantId === T).map((d) => plain("certificates", d)));
  add("regrade requests", rowsOf(data, "regradeRequests").filter((d) => attemptIds.has(d.attemptId) || d.tenantId === T).map((d) => plain("regrade_requests", d)));
  add("proctor events", rowsOf(data, "proctor_events").filter((d) => attemptIds.has(d.attemptId)).map((d) => side("proctor_events", ["attempt_id", "severity", "at"], [d.attemptId, d.severity, d.at], d)));
  add("location logs", rowsOf(data, "geofence_logs").filter((d) => attemptIds.has(d.attemptId) || regIds.has(d.registrationId)).map((d) => side("geofence_logs", ["registration_id", "attempt_id", "at"], [d.registrationId, d.attemptId, d.at], d)));
  add("exam media", rowsOf(data, "media_assets").filter((d) => examIds.has(d.examId)).map((d) => side("media_assets", ["exam_id", "at"], [d.examId, d.uploadedAt], d)));
  add("webcam snapshots", rowsOf(data, "snapshots").filter((d) => attemptIds.has(d.attemptId)).map((d) => side("snapshots", ["attempt_id", "at"], [d.attemptId, d.at], d)));
  add("books", books.map((d) => plain("books", d)));
  add("reading progress", rowsOf(data, "readingProgress").filter(ofStudentOrBook).map((d) => plain("reading_progress", d)));
  add("resource versions", rowsOf(data, "resourceVersions").filter((d) => bookIds.has(d.bookId) || d.tenantId === T).map((d) => plain("resource_versions", d)));
  add("resource bookmarks", rowsOf(data, "resourceBookmarks").filter(ofStudentOrBook).map((d) => plain("resource_bookmarks", d)));
  add("resource ratings", rowsOf(data, "resourceRatings").filter(ofStudentOrBook).map((d) => plain("resource_ratings", d)));
  add("resource downloads", rowsOf(data, "resourceDownloadLogs").filter(ofStudentOrBook).map((d) => plain("resource_download_logs", d)));
  add("announcements", announcements.map((d) => plain("announcements", d)));
  add("announcement reads", rowsOf(data, "announcementReads").filter((d) => annIds.has(d.announcementId) || studentIds.has(d.candidateId) || d.tenantId === T).map((d) => plain("announcement_reads", d)));
  add("classes", rowsOf(data, "classes").filter((d) => d.tenantId === T).map((d) => plain("class_groups", d)));

  const counts: Record<string, number> = {};
  for (const g of groups) if (g.stmts.length) counts[g.label] = g.stmts.length;

  // Every file starts by working out which account each old student maps to (their e-mail decides), so the rows that point at a
  // student land on the right account. It is the same in every file, so the files can be run one after another.
  const mapValues = students.map((s) => `(${q(String(s.id))}, ${q(String(s.email ?? "").toLowerCase())})`).join(",\n  ");
  const prelude = students.length
    ? "create temp table idmap on commit drop as\n"
      + "select v.old_id, coalesce((select u.id from users u where v.email <> '' and lower(u.doc->>'email') = v.email order by (u.id = v.old_id) desc limit 1), v.old_id) as new_id\n"
      + `from (values\n  ${mapValues}\n) as v(old_id, email);\n`
    : "create temp table idmap (old_id text, new_id text) on commit drop;\n";

  const files: RestoreFile[] = [];
  let buf: string[] = [];
  let bytes = 0;
  let n = 0;
  const flush = () => {
    if (buf.length === 0) return;
    n += 1;
    const name = `restore-${String(n).padStart(2, "0")}.sql`;
    const header = `-- ${name}: part ${n} of the restore for school ${T}. Safe to run more than once.\n`;
    files.push({ name, sql: `${header}begin;\n${prelude}\n${buf.join("\n")}\ncommit;\n`, rows: buf.length });
    buf = []; bytes = 0;
  };
  for (const g of groups) for (const s of g.stmts) {
    if (bytes + s.length > maxBytes && buf.length) flush();
    buf.push(s); bytes += s.length + 1;
  }
  flush();

  return { files, counts, students: students.length, takenAt: opts.takenAt };
}

/** A few queries to run afterwards, to see what the school has now. */
export function restoreCheckSql(tenantId: string): string {
  const T = q(tenantId);
  return [
    `-- What the school has now. Run it before and after the restore to see what came back.`,
    `select 'students' as what, count(*) from users where doc->>'tenantId' = ${T} and doc->>'role' = 'candidate'`,
    `union all select 'exams', count(*) from exams where doc->>'tenantId' = ${T}`,
    `union all select 'questions', count(*) from questions where doc->>'tenantId' = ${T}`,
    `union all select 'registrations', count(*) from registrations where doc->>'tenantId' = ${T}`,
    `union all select 'attempts', count(*) from attempts where doc->>'tenantId' = ${T}`,
    `union all select 'answers', count(*) from answers where tenant_id = ${T}`,
    `union all select 'certificates', count(*) from certificates where doc->>'tenantId' = ${T}`,
    `union all select 'books', count(*) from books where doc->>'tenantId' = ${T}`,
    `union all select 'announcements', count(*) from announcements where doc->>'tenantId' = ${T}`,
    `union all select 'classes', count(*) from class_groups where doc->>'tenantId' = ${T};`,
    ``,
  ].join("\n");
}
