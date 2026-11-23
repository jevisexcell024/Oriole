// Type only: the embedded database module is loaded on demand (see openPglite), so a
// production server using PostgreSQL never pays for parsing/holding it in memory.
import type { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes, createHash } from "node:crypto";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { encryptString } from "./crypto.ts";
import { BCRYPT_COST } from "./env.ts";
import type {
  User, Exam, Question, Registration, Attempt, Answer, ProctorEvent, Certificate, Snapshot, EmailMessage, Announcement, AnnouncementRead, OrgSettings, AuditLog,
  Faculty, Department, Program, Campus, AcademicYear, ClassGroup, RegradeRequest, Book, ReadingProgress,
  ResourceVersion, ResourceBookmark, ResourceRating, ResourceDownloadLog, GeofenceLog, CustomRole,
  ReliabilityIncident, ReliabilitySample, ReliabilityDailyRollup, ReliabilitySubsystemKey, MediaAsset, SuperAdmin,
  PlatformMaintenance, EmailTemplate, SupportTicket, Tenant, Plan, LicenseKey, MaintenanceWindow, PlatformBranding, TenantRequest, AuthSession, PlatformNotification,
} from "../shared/types.ts";
import { DEFAULT_LOCKDOWN, DEFAULT_LEARNING_STRUCTURE } from "../shared/types.ts";

export interface Schema {
  // The schools/organizations on this platform. Managed exclusively by Super
  // Admins — see shared/types.ts's Tenant doc comment for the naming
  // rationale and the tenant-retrofit plan for the isolation model this
  // collection is the root of.
  tenants: Tenant[];
  users: User[];
  // Platform-operator accounts for the Super Admin console — a fully separate
  // identity from `users` (see shared/types.ts's SuperAdmin doc comment and
  // server/superAdminAuth.ts). Its own audit trail lives off-mirror as
  // superAdminAuditStore, mirroring auditStore below but never sharing a table.
  superAdmins: SuperAdmin[];
  // Real, individually-revocable login sessions — one row per issued JWT (see
  // AuthSession's doc comment in shared/types.ts). Kept in the full mirror
  // (not off-mirror like snapshots/answers below) because every authenticated
  // request needs an O(1) in-memory revocation check, not a DB round-trip.
  authSessions: AuthSession[];
  // Real, persisted platform notifications — see PlatformNotification's doc
  // comment. One source of truth across every category, merged into the
  // tenant-user-facing feed at GET /api/notifications and served fresh for
  // Super Admins at GET /api/super-admin/notifications.
  platformNotifications: PlatformNotification[];
  // Single row (id: "platform"), read on every /api/* request by the
  // maintenance gate middleware — see PlatformMaintenance's doc comment.
  maintenance: PlatformMaintenance[];
  emailTemplates: EmailTemplate[];
  supportTickets: SupportTicket[];
  // Licensing — platform-global, Super-Admin-owned (see shared/types.ts's
  // Plan/LicenseKey doc comments). Small, low-write-volume collections, so
  // plain mirrored tables like everything else here rather than off-mirror.
  plans: Plan[];
  licenseKeys: LicenseKey[];
  tenantRequests: TenantRequest[];
  maintenanceWindows: MaintenanceWindow[];
  branding: PlatformBranding[];
  exams: Exam[];
  questions: Question[];
  registrations: Registration[];
  attempts: Attempt[];
  certificates: Certificate[];
  // NOTE: high-volume / per-attempt collections are deliberately NOT mirrored in
  // memory — they live in their own indexed tables and are served via dedicated
  // stores (direct queries) to keep per-node memory bounded:
  //   snapshots     → snapshotStore  (base64 webcam frames)
  //   proctorEvents → proctorStore   (per-attempt integrity events)
  //   answers       → answerStore    (per-attempt submitted answers)
  //   emails        → emailStore     (delivery log)
  //   auditLogs     → auditStore     (admin action trail)
  //   geofenceLogs  → geofenceStore  (per-registration/attempt GPS checks)
  announcements: Announcement[];
  settings: OrgSettings[];
  faculties: Faculty[];
  departments: Department[];
  programs: Program[];
  campuses: Campus[];
  academicYears: AcademicYear[];
  classes: ClassGroup[];
  regradeRequests: RegradeRequest[];
  books: Book[];
  readingProgress: ReadingProgress[];
  resourceVersions: ResourceVersion[];
  resourceBookmarks: ResourceBookmark[];
  resourceRatings: ResourceRating[];
  resourceDownloadLogs: ResourceDownloadLog[];
  announcementReads: AnnouncementRead[];
  customRoles: CustomRole[];
  // reliabilitySamples / reliabilityDailyRollups are deliberately NOT mirrored
  // (see the note above) — they live off-mirror via reliabilityStore /
  // reliabilityRollupStore to keep an unboundedly-growing time series out of
  // the full-mirror flush path.
  reliabilityIncidents: ReliabilityIncident[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gunzipAsync = promisify(gunzip);

const defaultData: Schema = {
  tenants: [],
  users: [], superAdmins: [], authSessions: [], platformNotifications: [], maintenance: [], emailTemplates: [], supportTickets: [], plans: [], licenseKeys: [], tenantRequests: [], maintenanceWindows: [], branding: [], exams: [], questions: [], registrations: [],
  attempts: [], certificates: [], announcements: [],
  settings: [],
  faculties: [], departments: [], programs: [], campuses: [], academicYears: [], classes: [], regradeRequests: [],
  books: [], readingProgress: [],
  resourceVersions: [], resourceBookmarks: [], resourceRatings: [], resourceDownloadLogs: [],
  announcementReads: [],
  customRoles: [],
  reliabilityIncidents: [],
};

// Each collection is stored in a Postgres table as (id, doc jsonb). This keeps a
// real, durable, transactional database underneath while the app's data interface
// stays stable.
const TABLES: { key: keyof Schema; table: string; idField: string }[] = [
  { key: "tenants", table: "tenants", idField: "id" },
  { key: "users", table: "users", idField: "id" },
  { key: "superAdmins", table: "super_admins", idField: "id" },
  { key: "authSessions", table: "auth_sessions", idField: "id" },
  { key: "platformNotifications", table: "platform_notifications", idField: "id" },
  { key: "maintenance", table: "platform_maintenance", idField: "id" },
  { key: "emailTemplates", table: "email_templates", idField: "id" },
  { key: "supportTickets", table: "support_tickets", idField: "id" },
  { key: "plans", table: "plans", idField: "id" },
  { key: "licenseKeys", table: "license_keys", idField: "id" },
  { key: "tenantRequests", table: "tenant_requests", idField: "id" },
  { key: "maintenanceWindows", table: "maintenance_windows", idField: "id" },
  { key: "branding", table: "branding", idField: "id" },
  { key: "exams", table: "exams", idField: "id" },
  { key: "questions", table: "questions", idField: "id" },
  { key: "registrations", table: "registrations", idField: "id" },
  { key: "attempts", table: "attempts", idField: "id" },
  { key: "certificates", table: "certificates", idField: "id" },
  { key: "announcements", table: "announcements", idField: "id" },
  { key: "settings", table: "settings", idField: "id" },
  { key: "faculties", table: "faculties", idField: "id" },
  { key: "departments", table: "departments", idField: "id" },
  { key: "programs", table: "programs", idField: "id" },
  { key: "campuses", table: "campuses", idField: "id" },
  { key: "academicYears", table: "academic_years", idField: "id" },
  { key: "classes", table: "class_groups", idField: "id" },
  { key: "regradeRequests", table: "regrade_requests", idField: "id" },
  { key: "books", table: "books", idField: "id" },
  { key: "readingProgress", table: "reading_progress", idField: "id" },
  { key: "resourceVersions", table: "resource_versions", idField: "id" },
  { key: "resourceBookmarks", table: "resource_bookmarks", idField: "id" },
  { key: "resourceRatings", table: "resource_ratings", idField: "id" },
  { key: "resourceDownloadLogs", table: "resource_download_logs", idField: "id" },
  { key: "announcementReads", table: "announcement_reads", idField: "id" },
  { key: "customRoles", table: "custom_roles", idField: "id" },
  { key: "reliabilityIncidents", table: "reliability_incidents", idField: "id" },
];

const TABLE_BY_KEY = new Map(TABLES.map((t) => [t.key, t]));

// ---------------------------------------------------------------------------
// Storage backend — the single seam between the app and the SQL engine.
// `DATABASE_URL` selects managed Postgres (node-postgres, pooled) for staging
// and production; with no URL we fall back to an embedded PGlite file for local
// dev and tests. Both speak the same (id, doc jsonb) schema and `$1` params, so
// nothing above this line changes when you point at RDS / Neon / Supabase.
// ---------------------------------------------------------------------------
interface Tx { query: (sql: string, params?: unknown[]) => Promise<unknown>; }
interface Backend {
  query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  exec: (sql: string) => Promise<void>;
  transaction: (fn: (tx: Tx) => Promise<void>) => Promise<void>;
  close: () => Promise<void>;
  readonly kind: "postgres" | "pglite";
}

let backend: Backend | null = null;

async function createBackend(overrideDataDir?: string): Promise<Backend> {
  const url = process.env.DATABASE_URL;
  if (url) {
    // Managed Postgres. Dynamically imported so the embedded path has no hard
    // dependency on `pg` at startup.
    const pgModule = (await import("pg")) as unknown as {
      default?: { Pool: new (cfg: unknown) => PgPool };
      Pool?: new (cfg: unknown) => PgPool;
    };
    const Pool = (pgModule.Pool ?? pgModule.default!.Pool);
    const pool = new Pool({
      connectionString: url,
      // 5 is plenty for short queries and keeps this app's share of the database server's
      // connection/process limit small on shared hosting. Raise via DATABASE_POOL_MAX if needed.
      max: Number(process.env.DATABASE_POOL_MAX ?? 5),
      ssl: process.env.DATABASE_SSL === "false" ? undefined : { rejectUnauthorized: false },
    });
    return {
      kind: "postgres",
      async query<T>(sql: string, params: unknown[] = []) {
        const res = await pool.query(sql, params);
        return { rows: res.rows as T[] };
      },
      async exec(sql: string) { await pool.query(sql); },
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await fn({ query: (sql, params) => client.query(sql, params as unknown[]) });
          await client.query("COMMIT");
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        } finally {
          client.release();
        }
      },
      async close() { await pool.end(); },
    };
  }

  // Embedded PGlite (dev / single-host prod). `memory://` keeps tests hermetic.
  const dataDir = overrideDataDir ?? (process.env.PGLITE_DIR || path.join(__dirname, ".pgdata"));
  const pg = await openPglite(dataDir);
  return {
    kind: "pglite",
    async query<T>(sql: string, params: unknown[] = []) {
      const res = await pg.query<T>(sql, params);
      return { rows: res.rows };
    },
    async exec(sql: string) { await pg.exec(sql); },
    async transaction(fn) { await pg.transaction(async (tx) => { await fn({ query: (sql, params) => tx.query(sql, params) }); }); },
    async close() { await pg.close(); },
  };
}

interface PgPool {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<unknown>; release: () => void }>;
  end: () => Promise<void>;
}

/**
 * Open the embedded PGlite store, self-healing the one known crash mode: an
 * unclean shutdown (host SIGKILLs the idle app) leaves a stale postmaster.pid
 * lock that makes the next boot fail with "PGlite failed to initialize".
 * On init failure we remove the stale lock and retry exactly once.
 */
async function openPglite(dataDir: string): Promise<PGlite> {
  let PGliteCtor: typeof import("@electric-sql/pglite").PGlite;
  try {
    ({ PGlite: PGliteCtor } = await import("@electric-sql/pglite"));
  } catch {
    throw new Error("No DATABASE_URL is set and the embedded database package is not installed. Set DATABASE_URL to your PostgreSQL connection string.");
  }
  const attempt = async () => {
    const inst = new PGliteCtor(dataDir);
    await inst.query("select 1"); // force init so failures surface here
    return inst;
  };
  try {
    return await attempt();
  } catch (err) {
    const pidFile = path.join(dataDir, "postmaster.pid");
    if (fs.existsSync(pidFile)) {
      console.warn("⚠️  Stale postmaster.pid from an unclean shutdown — removing and retrying.");
      fs.rmSync(pidFile, { force: true });
      return await attempt();
    }
    throw err;
  }
}

const be = () => {
  if (!backend) throw new Error("Database not initialized — call initDb() before using db.");
  return backend;
};

// ── Single-process guard ──
// The in-memory mirror below is per process: if a host starts a SECOND copy of this app
// against the same database, each copy would serve from its own (diverging) memory — one
// can answer "attempt not found" for an exam the other started. Holding a PostgreSQL
// advisory lock on a dedicated connection lets the second copy notice and say so loudly.
let instanceConflict = false;
let instanceLockClient: { end: () => Promise<void> } | null = null;
export const hasInstanceConflict = () => instanceConflict;

/** Runs `tryOnce` every `ms` until it reports success, then calls `onDone` and stops. Attempts never
 *  overlap, a failed attempt is simply retried, and the timer never keeps the process alive.
 *  Returns a function that cancels it. */
export function pollUntil(tryOnce: () => Promise<boolean>, ms: number, onDone: () => void): () => void {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      if (await tryOnce()) { clearInterval(timer); onDone(); }
    } catch { /* try again next time */ } finally { busy = false; }
  }, ms);
  (timer as { unref?: () => void }).unref?.();
  return () => clearInterval(timer);
}

/** One attempt at the lock, on a dedicated connection that is kept open while we hold it. */
async function tryTakeInstanceLock(url: string, onLost: () => void): Promise<boolean> {
  const pgModule = (await import("pg")) as unknown as {
    default?: { Client: new (cfg: unknown) => PgClient };
    Client?: new (cfg: unknown) => PgClient;
  };
  const Client = pgModule.Client ?? pgModule.default!.Client;
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10000, ssl: process.env.DATABASE_SSL === "false" ? undefined : { rejectUnauthorized: false } });
  let lost = false;
  const disconnected = () => {
    if (lost) return;
    lost = true;
    if (instanceLockClient !== client) return;
    instanceConflict = true;
    onLost();
  };
  client.on("error", disconnected);
  client.on("end", disconnected);
  let won = false;
  try {
    await client.connect();
    const { rows } = await client.query("select pg_try_advisory_lock(727001) as ok");
    won = !lost && !!rows[0]?.ok;
  } finally {
    if (won) instanceLockClient = client;
    else await client.end().catch(() => { /* ignore */ });
  }
  return won;
}

/** Returns false if another process already holds the lock (or true / not applicable). */
export async function claimInstanceLock(onLost: () => void): Promise<boolean> {
  const url = process.env.DATABASE_URL;
  if (!url) return true;
  const acquired = await tryTakeInstanceLock(url, onLost);
  instanceConflict = !acquired;
  return acquired;
}
interface PgClient {
  on: (event: "error" | "end", listener: () => void) => void;
  connect: () => Promise<void>;
  query: (sql: string) => Promise<{ rows: { ok?: boolean }[] }>;
  end: () => Promise<void>;
}
export async function releaseInstanceLock() {
  const client = instanceLockClient;
  instanceLockClient = null;
  await client?.end().catch(() => { /* connection already lost */ });
}

// Serializes full-mirror flushes: the delete-then-reinsert in write() is not
// safe to run concurrently on a real (non-PGlite) backend — two overlapping
// flushes race on the same rows. Chaining them makes write() atomic per process.
let writeChain: Promise<void> = Promise.resolve();

/** Most rows / most text one INSERT statement carries. A full flush used to send ONE statement PER ROW, and against a database on
 *  another machine every statement is a network round trip, so saving a few thousand rows took many seconds. Batched, it takes a few. */
const ROWS_PER_STATEMENT = 200;
const BYTES_PER_STATEMENT = 4_000_000; // a row can carry a PDF or a large image, so size bounds a statement too

/**
 * Writes `items` into `table` (insert, or overwrite the row with the same id) in a few batched statements instead of one per row.
 * If two items share an id the LAST one wins (a single statement may not touch the same row twice).
 */
async function upsertBatched(run: Tx["query"], table: string, idField: string, items: Record<string, unknown>[]): Promise<void> {
  const byId = new Map<string, string>();
  for (const item of items) byId.set(String(item[idField]), JSON.stringify(item));
  let ids: string[] = [];
  let docs: string[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!ids.length) return;
    await run(
      `insert into ${table}(id, doc) select i, d::jsonb from unnest($1::text[], $2::text[]) as u(i, d)
       on conflict (id) do update set doc = excluded.doc`,
      [ids, docs],
    );
    ids = []; docs = []; bytes = 0;
  };
  for (const [id, doc] of byId) {
    ids.push(id); docs.push(doc); bytes += doc.length;
    if (ids.length >= ROWS_PER_STATEMENT || bytes >= BYTES_PER_STATEMENT) await flush();
  }
  await flush();
}

/** Replaces one table's rows with the mirror's current rows (same order), as one transaction. */
async function rewriteTable(tx: Tx, key: keyof Schema): Promise<void> {
  const meta = TABLE_BY_KEY.get(key)!;
  const rows = [...(db.data[key] as unknown as Record<string, unknown>[])];
  await tx.query(`delete from ${meta.table}`);
  await upsertBatched((sql, params) => tx.query(sql, params), meta.table, meta.idField, rows);
}

export const db: {
  data: Schema;
  read: () => Promise<void>;
  write: () => Promise<void>;
  upsert: <K extends keyof Schema>(key: K, item: Schema[K][number]) => Promise<void>;
  /** Creates a NEW row: persists it AND adds it to the in-memory mirror. The app serves everything from
   *  the mirror, so a row that is only upserted is invisible (the user can't be found, their session is
   *  refused) until the next restart. upsert() is for objects already in the mirror. */
  insert: <K extends keyof Schema>(key: K, item: Schema[K][number]) => Promise<void>;
  /** Runs `fn` inside a real database transaction — every `tx.upsert()` call
   *  inside it commits together or not at all (ROLLBACK + rethrow on any
   *  error). For a multi-table write that must never partially succeed (e.g.
   *  creating a tenant + its settings + its admin user as one unit).
   *  Only writes SQL rows — it deliberately does NOT touch db.data's
   *  in-memory mirror. Update db.data yourself, and only AFTER this resolves
   *  successfully: mutating it inside `fn` (or before awaiting this call)
   *  would leave the in-memory mirror ahead of the database on a rollback. */
  transaction: (fn: (tx: {
    upsert: <K extends keyof Schema>(key: K, item: Schema[K][number]) => Promise<void>;
    /** Many rows of one table in a few batched statements (use instead of looping over `upsert`). */
    upsertMany: <K extends keyof Schema>(key: K, items: Schema[K]) => Promise<void>;
    removeMany: (key: keyof Schema, ids: string[]) => Promise<void>;
    upsertAnswers: (tenantId: string | null, answers: Answer[]) => Promise<void>;
  }) => Promise<void>) => Promise<void>;
  /** Many rows of one table at once, in a few batched statements. Like `upsert`, the caller keeps db.data in sync. */
  upsertMany: <K extends keyof Schema>(key: K, items: Schema[K]) => Promise<void>;
  /** Rewrites ONE table from the in-memory mirror (e.g. after reordering its rows) — far cheaper than write(), which rewrites all of them. */
  writeTable: (key: keyof Schema) => Promise<void>;
  remove: (key: keyof Schema, id: string) => Promise<void>;
  removeMany: (key: keyof Schema, ids: string[]) => Promise<void>;
  close: () => Promise<void>;
  ping: () => Promise<void>;
  backendKind: () => "postgres" | "pglite";
} = {
  data: structuredClone(defaultData),
  async read() {
    for (const { key, table } of TABLES) {
      const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table}`);
      (db.data[key] as unknown[]) = rows.map((r) => r.doc);
    }
  },
  // Full snapshot flush — used by initDb/seed and the (rare) bulk admin operations.
  async write() {
    // Serialize flushes (never interleave) and snapshot each table before
    // writing so a concurrent push can't mutate the array mid-iteration.
    // Batched (see upsertBatched) and an upsert, not a plain insert, so a duplicate id can never crash the flush.
    const run = writeChain.then(() => be().transaction(async (tx) => {
      for (const { key } of TABLES) await rewriteTable(tx, key);
    }));
    // Keep the chain alive even if this flush throws (don't wedge later writes).
    writeChain = run.then(() => undefined, () => undefined);
    await run;
  },
  async writeTable(key) {
    const run = writeChain.then(() => be().transaction((tx) => rewriteTable(tx, key)));
    writeChain = run.then(() => undefined, () => undefined);
    await run;
  },
  async upsertMany(key, items) {
    const meta = TABLE_BY_KEY.get(key)!;
    await upsertBatched((sql, params) => be().query(sql, params), meta.table, meta.idField, items as unknown as Record<string, unknown>[]);
  },
  // Targeted single-row write — O(1) regardless of dataset size. Used by hot paths
  // (answer saves, snapshots, proctor events) so one change touches one row, not the
  // whole database. The caller keeps db.data in sync; this persists just that row.
  async upsert(key, item) {
    const meta = TABLE_BY_KEY.get(key)!;
    const id = String((item as unknown as Record<string, unknown>)[meta.idField]);
    await be().query(
      `insert into ${meta.table}(id, doc) values ($1, $2::jsonb)
       on conflict (id) do update set doc = excluded.doc`,
      [id, JSON.stringify(item)],
    );
  },
  async insert(key, item) {
    const meta = TABLE_BY_KEY.get(key)!;
    const id = String((item as unknown as Record<string, unknown>)[meta.idField]);
    await db.upsert(key, item); // durable first: memory must never get ahead of the database
    const rows = db.data[key] as unknown as Record<string, unknown>[];
    const at = rows.findIndex((r) => String(r[meta.idField]) === id);
    if (at >= 0) rows[at] = item as unknown as Record<string, unknown>;
    else rows.push(item as unknown as Record<string, unknown>);
  },
  async transaction(fn) {
    await be().transaction(async (tx) => {
      await fn({
        async upsertAnswers(tenantId, answers) {
          // Bound the size of each statement for exams with large file answers.
          for (let offset = 0; offset < answers.length; offset += 25) {
            await tx.query(
              `insert into answers(id, attempt_id, doc, tenant_id)
               select doc->>'id', doc->>'attemptId', doc, $2 from jsonb_array_elements($1::jsonb) as docs(doc)
               on conflict (id) do update set doc = excluded.doc, attempt_id = excluded.attempt_id, tenant_id = excluded.tenant_id`,
              [JSON.stringify(answers.slice(offset, offset + 25)), tenantId],
            );
          }
        },
        async upsert(key, item) {
          const meta = TABLE_BY_KEY.get(key)!;
          const id = String((item as unknown as Record<string, unknown>)[meta.idField]);
          await tx.query(
            `insert into ${meta.table}(id, doc) values ($1, $2::jsonb)
             on conflict (id) do update set doc = excluded.doc`,
            [id, JSON.stringify(item)],
          );
        },
        async upsertMany(key, items) {
          const meta = TABLE_BY_KEY.get(key)!;
          await upsertBatched((sql, params) => tx.query(sql, params), meta.table, meta.idField, items as unknown as Record<string, unknown>[]);
        },
        async removeMany(key, ids) {
          if (ids.length === 0) return;
          const meta = TABLE_BY_KEY.get(key)!;
          await tx.query(`delete from ${meta.table} where id = any($1::text[])`, [ids.map(String)]);
        },
      });
    });
  },
  async remove(key, id) {
    const meta = TABLE_BY_KEY.get(key)!;
    await be().query(`delete from ${meta.table} where id = $1`, [String(id)]);
  },
  async removeMany(key, ids) {
    if (ids.length === 0) return;
    const meta = TABLE_BY_KEY.get(key)!;
    await be().query(`delete from ${meta.table} where id = any($1::text[])`, [ids.map(String)]);
  },
  async close() { if (backend) { await backend.close(); backend = null; } },
  async ping() { await be().query("select 1"); },
  backendKind() { return be().kind; },
};

// Off-mirror tables (see the comment on Schema above) — not part of TABLES
// because they're never held in the in-memory mirror, but a full backup needs
// every row from every table, mirrored or not.
const OFF_MIRROR_TABLES = ["snapshots", "answers", "proctor_events", "audit_logs", "super_admin_audit_logs", "emails", "geofence_logs", "reliability_samples", "reliability_daily_rollups", "media_assets"];

/** Full logical snapshot of every row in every table (mirrored + off-mirror),
 *  keyed by collection/table name. Used for backups — a plain SELECT per table,
 *  not wrapped in one giant transaction, since a backup running alongside normal
 *  traffic accepts "consistent as of roughly now" rather than blocking writes. */
export async function dumpAll(): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const { key, table } of TABLES) {
    const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table}`);
    out[key] = rows.map((r) => r.doc);
  }
  for (const table of OFF_MIRROR_TABLES) {
    const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table}`);
    out[table] = rows.map((r) => r.doc);
  }
  return out;
}

/** Same data as dumpAll(), but yielded one table at a time so a backup never holds the
 *  whole database in memory at once. `skip` leaves named tables out (e.g. "snapshots"). */
export async function* dumpEach(skip: string[] = []): AsyncGenerator<[string, unknown[]]> {
  for (const { key, table } of TABLES) {
    if (skip.includes(key)) continue;
    const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table}`);
    yield [key, rows.map((r) => r.doc)];
  }
  for (const table of OFF_MIRROR_TABLES) {
    if (skip.includes(table)) continue;
    const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table}`);
    yield [table, rows.map((r) => r.doc)];
  }
}

// Tenant-scoped mirrored collections eligible for the Super Admin export/delete
// tools below — every collection that carries a tenantId, in TABLES order.
// Deliberately excludes platform-global collections with no tenantId (tenants
// itself, superAdmins, maintenance, emailTemplates, reliabilityIncidents) and
// "settings", which is keyed by id === tenantId rather than a tenantId field
// and is handled as a one-row special case in both functions below.
const TENANT_SCOPED_COLLECTIONS: (keyof Schema)[] = [
  "users", "supportTickets", "exams", "questions", "registrations", "attempts", "certificates",
  "announcements", "faculties", "departments", "programs", "campuses", "academicYears",
  "classes", "regradeRequests", "books", "readingProgress", "resourceVersions", "resourceBookmarks",
  "resourceRatings", "resourceDownloadLogs", "announcementReads", "customRoles",
];

/** Full export of one tenant's own data — every row it owns across the mirrored
 *  collections above, its one OrgSettings row, and the 7 tenant-aware off-mirror
 *  tables (see TENANT_ID_TABLES) — the "compliance/offboarding data export" tool
 *  from the original Super Admin plan. Secrets that would never help the tenant
 *  (password hashes, 2FA secrets, hashed API keys) are stripped; everything else
 *  is exactly what's in the database. */
export async function exportTenantData(tenantId: string): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  const tenant = db.data!.tenants.find((t) => t.id === tenantId);
  out.tenant = tenant ? [tenant] : [];
  const settingsRow = db.data!.settings.find((s) => s.id === tenantId);
  out.settings = settingsRow ? [{ ...settingsRow, apiKeys: undefined }] : [];
  for (const key of TENANT_SCOPED_COLLECTIONS) {
    const rows = (db.data![key] as unknown as Record<string, unknown>[]).filter((r) => r.tenantId === tenantId);
    out[key] = key === "users"
      ? rows.map((r) => ({ ...r, passwordHash: undefined, twoFactorSecret: undefined, twoFactorBackupCodes: undefined }))
      : rows;
  }
  for (const table of TENANT_ID_TABLES) {
    const { rows } = await be().query<{ doc: unknown }>(`select doc from ${table} where tenant_id = $1`, [tenantId]);
    out[table] = rows.map((r) => r.doc);
  }
  return out;
}

/** Irreversibly deletes every row this tenant owns — every collection above,
 *  its OrgSettings row, every off-mirror row, and the Tenant row itself. The
 *  "full tenant data deletion" compliance tool from the original Super Admin
 *  plan; the caller is expected to gate this behind its own confirmation flow
 *  and audit the returned counts (what was actually deleted, not just that a
 *  delete was requested). */
export async function deleteTenantData(tenantId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const mutableData = db.data as unknown as Record<string, { id: string; tenantId?: string }[]>;
  for (const key of TENANT_SCOPED_COLLECTIONS) {
    const arr = mutableData[key];
    const removedIds = arr.filter((r) => r.tenantId === tenantId).map((r) => r.id);
    if (removedIds.length) {
      mutableData[key] = arr.filter((r) => r.tenantId !== tenantId);
      await db.removeMany(key, removedIds);
    }
    counts[key] = removedIds.length;
  }
  const settingsRow = db.data!.settings.find((s) => s.id === tenantId);
  if (settingsRow) {
    db.data!.settings = db.data!.settings.filter((s) => s.id !== tenantId);
    await db.remove("settings", tenantId);
  }
  counts.settings = settingsRow ? 1 : 0;
  for (const table of TENANT_ID_TABLES) {
    const { rows } = await be().query<{ id: string }>(`delete from ${table} where tenant_id = $1 returning id`, [tenantId]);
    counts[table] = rows.length;
  }
  const hadTenant = db.data!.tenants.some((t) => t.id === tenantId);
  db.data!.tenants = db.data!.tenants.filter((t) => t.id !== tenantId);
  if (hadTenant) await db.remove("tenants", tenantId);
  return counts;
}

// Proctoring webcam frames — stored in their own table with indexed attempt_id /
// at columns and queried directly (never held in the in-memory mirror). This
// keeps per-node memory bounded regardless of how many frames accumulate, and
// makes the data correct across multiple API instances without a shared cache.
export const snapshotStore = {
  async add(frame: Snapshot): Promise<void> {
    // tenant_id isn't part of the Snapshot doc itself (webcam frames are always
    // reached through an already tenant-checked attempt) — resolved from the
    // owning attempt here purely so the column stays populated for defense in
    // depth, matching every other off-mirror table.
    const tenantId = db.data!.attempts.find((a) => a.id === frame.attemptId)?.tenantId ?? null;
    await be().query(
      `insert into snapshots(id, attempt_id, at, doc, tenant_id) values ($1, $2, $3, $4::jsonb, $5)
       on conflict (id) do update set doc = excluded.doc, attempt_id = excluded.attempt_id, at = excluded.at, tenant_id = excluded.tenant_id`,
      [frame.id, frame.attemptId, frame.at, JSON.stringify(frame), tenantId],
    );
  },
  async forAttempt(attemptId: string): Promise<Snapshot[]> {
    const { rows } = await be().query<{ doc: Snapshot }>(
      `select doc from snapshots where attempt_id = $1 order by at asc`, [attemptId]);
    return rows.map((r) => r.doc);
  },
  async latest(attemptId: string): Promise<Snapshot | null> {
    const { rows } = await be().query<{ doc: Snapshot }>(
      `select doc from snapshots where attempt_id = $1 order by at desc limit 1`, [attemptId]);
    return rows[0]?.doc ?? null;
  },
  /** Newest frame for each of several attempts in ONE query. The live monitor used to
   *  run a separate query per candidate on every refresh — dozens of simultaneous
   *  queries every few seconds for a large exam. */
  async latestForAttempts(attemptIds: string[]): Promise<Map<string, Snapshot>> {
    const out = new Map<string, Snapshot>();
    if (attemptIds.length === 0) return out;
    const { rows } = await be().query<{ attempt_id: string; doc: Snapshot }>(
      `select distinct on (attempt_id) attempt_id, doc from snapshots
         where attempt_id = any($1::text[]) order by attempt_id, at desc`, [attemptIds]);
    for (const r of rows) out.set(r.attempt_id, r.doc);
    return out;
  },
  /** Keep only the most recent `cap` frames for an attempt; delete the rest. */
  async trim(attemptId: string, cap: number): Promise<void> {
    await be().query(
      `delete from snapshots where id in (
         select id from snapshots where attempt_id = $1 order by at desc offset $2)`,
      [attemptId, cap]);
  },
  async removeForAttempts(attemptIds: string[]): Promise<void> {
    if (attemptIds.length === 0) return;
    await be().query(`delete from snapshots where attempt_id = any($1::text[])`, [attemptIds]);
  },
  /** Retention purge — returns the number of frames removed. */
  async purgeOlderThan(cutoffIso: string): Promise<number> {
    const { rows } = await be().query<{ id: string }>(
      `delete from snapshots where at < $1 returning id`, [cutoffIso]);
    return rows.length;
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from snapshots`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Media assets (Language & Media Assessment module) — off-mirror, indexed by
// exam. Base64 data URL storage, same model as file_upload answers and Book
// resources, just its own table so large blobs never sit in the in-memory
// `questions` mirror (questions IS mirrored — see the Schema comment above).
export const mediaAssetStore = {
  async add(asset: MediaAsset): Promise<void> {
    const tenantId = db.data!.exams.find((e) => e.id === asset.examId)?.tenantId ?? null;
    await be().query(
      `insert into media_assets(id, exam_id, at, doc, tenant_id) values ($1, $2, $3, $4::jsonb, $5)
       on conflict (id) do update set doc = excluded.doc, exam_id = excluded.exam_id, at = excluded.at, tenant_id = excluded.tenant_id`,
      [asset.id, asset.examId, asset.uploadedAt, JSON.stringify(asset), tenantId],
    );
  },
  async get(id: string): Promise<MediaAsset | null> {
    const { rows } = await be().query<{ doc: MediaAsset }>(`select doc from media_assets where id = $1`, [id]);
    return rows[0]?.doc ?? null;
  },
  async removeForExam(examId: string): Promise<void> {
    await be().query(`delete from media_assets where exam_id = $1`, [examId]);
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from media_assets`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Submitted answers — off-mirror, indexed by attempt. Grading reads/writes a
// single attempt's answers at a time; list views batch via `forAttempts`.
export const answerStore = {
  async prepareResponse(attemptId: string, questionId: string, value: unknown): Promise<Answer> {
    const existing = await this.forAttemptQuestion(attemptId, questionId);
    if (existing) return { ...existing, value: String(value ?? "") };
    // Two concurrent first saves share a primary key. Updates to older answers
    // keep their original IDs so existing grading links remain valid.
    const id = "answer_" + createHash("sha256").update(JSON.stringify([attemptId, questionId])).digest("hex");
    return { id, attemptId, questionId, value: String(value ?? ""), correct: null };
  },
  async upsert(answer: Answer): Promise<void> {
    const tenantId = db.data!.attempts.find((a) => a.id === answer.attemptId)?.tenantId ?? null;
    await be().query(
      `insert into answers(id, attempt_id, doc, tenant_id) values ($1, $2, $3::jsonb, $4)
       on conflict (id) do update set doc = excluded.doc, attempt_id = excluded.attempt_id, tenant_id = excluded.tenant_id`,
      [answer.id, answer.attemptId, JSON.stringify(answer), tenantId]);
  },
  async forAttempt(attemptId: string): Promise<Answer[]> {
    const { rows } = await be().query<{ doc: Answer }>(
      `select doc from answers where attempt_id = $1`, [attemptId]);
    return rows.map((r) => r.doc);
  },
  async forAttempts(attemptIds: string[]): Promise<Map<string, Answer[]>> {
    const map = new Map<string, Answer[]>();
    if (attemptIds.length === 0) return map;
    const { rows } = await be().query<{ doc: Answer }>(
      `select doc from answers where attempt_id = any($1::text[])`, [attemptIds]);
    for (const r of rows) {
      const arr = map.get(r.doc.attemptId) ?? [];
      arr.push(r.doc);
      map.set(r.doc.attemptId, arr);
    }
    return map;
  },
  async answeredCounts(attemptIds: string[]): Promise<Map<string, number>> {
    if (!attemptIds.length) return new Map();
    const { rows } = await be().query<{attempt_id: string; count: string}>(
      `select attempt_id, count(*)::text as count from answers
       where attempt_id = any($1::text[]) and doc->>'value' <> '' group by attempt_id`, [attemptIds]);
    return new Map(rows.map((row) => [row.attempt_id, Number(row.count)]));
  },
  async byId(id: string): Promise<Answer | null> {
    const { rows } = await be().query<{ doc: Answer }>(`select doc from answers where id = $1`, [id]);
    return rows[0]?.doc ?? null;
  },
  async forAttemptQuestion(attemptId: string, questionId: string): Promise<Answer | null> {
    const rows = (await this.forAttempt(attemptId)).filter((a) => a.questionId === questionId);
    return rows[0] ?? null;
  },
  async removeForAttempts(attemptIds: string[]): Promise<void> {
    if (attemptIds.length === 0) return;
    await be().query(`delete from answers where attempt_id = any($1::text[])`, [attemptIds]);
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from answers`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Proctoring integrity events — off-mirror, indexed by attempt + severity.
// Batched `forAttempts` keeps list/aggregate handlers to one query instead of N.
export const proctorStore = {
  async add(event: ProctorEvent): Promise<void> {
    const tenantId = db.data!.attempts.find((a) => a.id === event.attemptId)?.tenantId ?? null;
    await be().query(
      `insert into proctor_events(id, attempt_id, severity, at, doc, tenant_id) values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (id) do update set doc = excluded.doc, attempt_id = excluded.attempt_id, severity = excluded.severity, at = excluded.at, tenant_id = excluded.tenant_id`,
      [event.id, event.attemptId, event.severity, event.at, JSON.stringify(event), tenantId]);
  },
  async forAttempt(attemptId: string): Promise<ProctorEvent[]> {
    const { rows } = await be().query<{ doc: ProctorEvent }>(
      `select doc from proctor_events where attempt_id = $1 order by at asc`, [attemptId]);
    return rows.map((r) => r.doc);
  },
  /** Batched: one query for many attempts → Map keyed by attemptId. */
  async forAttempts(attemptIds: string[]): Promise<Map<string, ProctorEvent[]>> {
    const map = new Map<string, ProctorEvent[]>();
    if (attemptIds.length === 0) return map;
    const { rows } = await be().query<{ doc: ProctorEvent }>(
      `select doc from proctor_events where attempt_id = any($1::text[]) order by at asc`, [attemptIds]);
    for (const r of rows) {
      const arr = map.get(r.doc.attemptId) ?? [];
      arr.push(r.doc);
      map.set(r.doc.attemptId, arr);
    }
    return map;
  },
  /** All non-"info" events across every attempt (for cross-exam aggregations). */
  async allFlagged(): Promise<ProctorEvent[]> {
    const { rows } = await be().query<{ doc: ProctorEvent }>(
      `select doc from proctor_events where severity <> 'info' order by at asc`);
    return rows.map((r) => r.doc);
  },
  async removeForAttempts(attemptIds: string[]): Promise<void> {
    if (attemptIds.length === 0) return;
    await be().query(`delete from proctor_events where attempt_id = any($1::text[])`, [attemptIds]);
  },
  async removeByIds(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    await be().query(`delete from proctor_events where id = any($1::text[])`, [ids]);
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from proctor_events`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Geofence GPS checks — off-mirror, indexed by registration + attempt. Every
// check (success or failure) is kept for the location audit trail/report.
export const geofenceStore = {
  async add(log: GeofenceLog): Promise<void> {
    // examId is always present (unlike attemptId, which is null for pre-attempt
    // entry checks), so resolve tenant through the exam rather than the attempt.
    const tenantId = db.data!.exams.find((e) => e.id === log.examId)?.tenantId ?? null;
    await be().query(
      `insert into geofence_logs(id, registration_id, attempt_id, at, doc, tenant_id) values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (id) do update set doc = excluded.doc, registration_id = excluded.registration_id, attempt_id = excluded.attempt_id, at = excluded.at, tenant_id = excluded.tenant_id`,
      [log.id, log.registrationId, log.attemptId, log.at, JSON.stringify(log), tenantId]);
  },
  async forRegistration(registrationId: string): Promise<GeofenceLog[]> {
    const { rows } = await be().query<{ doc: GeofenceLog }>(
      `select doc from geofence_logs where registration_id = $1 order by at asc`, [registrationId]);
    return rows.map((r) => r.doc);
  },
  async forAttempt(attemptId: string): Promise<GeofenceLog[]> {
    const { rows } = await be().query<{ doc: GeofenceLog }>(
      `select doc from geofence_logs where attempt_id = $1 order by at asc`, [attemptId]);
    return rows.map((r) => r.doc);
  },
  async forAttempts(attemptIds: string[]): Promise<Map<string, GeofenceLog[]>> {
    const map = new Map<string, GeofenceLog[]>();
    if (attemptIds.length === 0) return map;
    const { rows } = await be().query<{ doc: GeofenceLog }>(
      `select doc from geofence_logs where attempt_id = any($1::text[]) order by at asc`, [attemptIds]);
    for (const r of rows) {
      const arr = map.get(r.doc.attemptId!) ?? [];
      arr.push(r.doc);
      map.set(r.doc.attemptId!, arr);
    }
    return map;
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from geofence_logs`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Status & Reliability Center — raw per-tick health-check samples, off-mirror
// and indexed by (subsystem, at) since they're always read by time window and
// never by full-collection iteration. Kept only briefly (see
// RELIABILITY_RAW_RETENTION_DAYS in server/reliability.ts) then rolled up and
// purged — see reliabilityRollupStore for the durable long-term aggregate.
export const reliabilityStore = {
  async add(sample: ReliabilitySample): Promise<void> {
    await be().query(
      `insert into reliability_samples(id, subsystem, at, doc) values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set doc = excluded.doc, subsystem = excluded.subsystem, at = excluded.at`,
      [sample.id, sample.subsystem, sample.at, JSON.stringify(sample)]);
  },
  /** All samples for one subsystem (or every subsystem, if null) within [fromIso, toIso]. */
  async forWindow(subsystem: ReliabilitySubsystemKey | null, fromIso: string, toIso: string): Promise<ReliabilitySample[]> {
    const { rows } = subsystem
      ? await be().query<{ doc: ReliabilitySample }>(
          `select doc from reliability_samples where subsystem = $1 and at >= $2 and at <= $3 order by at asc`,
          [subsystem, fromIso, toIso])
      : await be().query<{ doc: ReliabilitySample }>(
          `select doc from reliability_samples where at >= $1 and at <= $2 order by at asc`,
          [fromIso, toIso]);
    return rows.map((r) => r.doc);
  },
  /** Retention purge — returns the number of samples removed. */
  async purgeOlderThan(cutoffIso: string): Promise<number> {
    const { rows } = await be().query<{ id: string }>(
      `delete from reliability_samples where at < $1 returning id`, [cutoffIso]);
    return rows.length;
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from reliability_samples`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Daily aggregates — small (~7 rows/day), kept indefinitely, backs the
// 7d/30d/90d/365d timeline views without needing unbounded raw retention.
export const reliabilityRollupStore = {
  async upsert(rollup: ReliabilityDailyRollup): Promise<void> {
    await be().query(
      `insert into reliability_daily_rollups(id, subsystem, date, doc) values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set doc = excluded.doc, subsystem = excluded.subsystem, date = excluded.date`,
      [rollup.id, rollup.subsystem, rollup.date, JSON.stringify(rollup)]);
  },
  /** Rollups for one subsystem (or every subsystem, if null) within [fromDate, toDate] (UTC YYYY-MM-DD). */
  async forWindow(subsystem: ReliabilitySubsystemKey | null, fromDate: string, toDate: string): Promise<ReliabilityDailyRollup[]> {
    const { rows } = subsystem
      ? await be().query<{ doc: ReliabilityDailyRollup }>(
          `select doc from reliability_daily_rollups where subsystem = $1 and date >= $2 and date <= $3 order by date asc`,
          [subsystem, fromDate, toDate])
      : await be().query<{ doc: ReliabilityDailyRollup }>(
          `select doc from reliability_daily_rollups where date >= $1 and date <= $2 order by date asc`,
          [fromDate, toDate]);
    return rows.map((r) => r.doc);
  },
  async totalCount(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from reliability_daily_rollups`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Admin action trail — append-only, off-mirror, indexed by time.
// Tamper-evident: every entry hash-chains to the previous one, so any later edit
// or deletion of a row breaks chain verification.
function auditEntryHash(prevHash: string, log: AuditLog): string {
  const core = JSON.stringify([log.id, log.at, log.actorId, log.actorName, log.action, log.target]);
  return createHash("sha256").update(prevHash + core).digest("hex");
}
export const auditStore = {
  async add(log: AuditLog): Promise<void> {
    const tip = (await this.recent(1))[0];
    const prevHash = tip?.hash ?? "";
    log.prevHash = prevHash;
    log.hash = auditEntryHash(prevHash, log);
    await be().query(
      `insert into audit_logs(id, at, tenant_id, doc) values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set doc = excluded.doc, at = excluded.at, tenant_id = excluded.tenant_id`,
      [log.id, log.at, log.tenantId ?? null, JSON.stringify(log)]);
  },
  /** Recompute the chain to detect any edited or removed entry. Legacy rows
   *  (written before chaining) are allowed only before the chain starts. */
  async verifyChain(): Promise<{ ok: boolean; brokenAt: string | null; entries: number }> {
    const { rows } = await be().query<{ doc: AuditLog }>(`select doc from audit_logs order by at asc`);
    let prev = ""; let started = false; let n = 0;
    for (const r of rows) {
      const log = r.doc;
      if (!log.hash) { if (started) return { ok: false, brokenAt: log.id, entries: n }; continue; }
      started = true; n++;
      if (log.hash !== auditEntryHash(prev, log) || (log.prevHash ?? "") !== prev) return { ok: false, brokenAt: log.id, entries: n };
      prev = log.hash;
    }
    return { ok: true, brokenAt: null, entries: n };
  },
  async recent(limit: number): Promise<AuditLog[]> {
    const { rows } = await be().query<{ doc: AuditLog }>(
      `select doc from audit_logs order by at desc limit $1`, [limit]);
    return rows.map((r) => r.doc);
  },
  /** The tenant-scoped equivalent of recent() — every tenant-facing audit-log
   *  view (the Audit Logs page, the dashboard's "recent activity" widget)
   *  must use this, never recent(), which is platform-wide and would show
   *  one school's activity to another's admin. */
  async recentForTenant(tenantId: string, limit: number): Promise<AuditLog[]> {
    const { rows } = await be().query<{ doc: AuditLog }>(
      `select doc from audit_logs where tenant_id = $1 order by at desc limit $2`, [tenantId, limit]);
    return rows.map((r) => r.doc);
  },
  async count(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from audit_logs`);
    return Number(rows[0]?.n ?? 0);
  },
  async purgeOlderThan(cutoffIso: string): Promise<number> {
    const { rows } = await be().query<{ id: string }>(`delete from audit_logs where at < $1 returning id`, [cutoffIso]);
    return rows.length;
  },
};

// Super Admin action trail — same append-only, hash-chained, off-mirror shape
// as auditStore above, but its own table: a tenant admin (even a compromised
// one) must never be able to read or tamper with platform-operator activity,
// and vice versa — no shared table, no shared query path.
function superAdminAuditEntryHash(prevHash: string, log: AuditLog): string {
  const core = JSON.stringify([log.id, log.at, log.actorId, log.actorName, log.action, log.target]);
  return createHash("sha256").update(prevHash + core).digest("hex");
}
export const superAdminAuditStore = {
  async add(log: AuditLog): Promise<void> {
    const tip = (await this.recent(1))[0];
    const prevHash = tip?.hash ?? "";
    log.prevHash = prevHash;
    log.hash = superAdminAuditEntryHash(prevHash, log);
    await be().query(
      `insert into super_admin_audit_logs(id, at, doc) values ($1, $2, $3::jsonb)
       on conflict (id) do update set doc = excluded.doc, at = excluded.at`,
      [log.id, log.at, JSON.stringify(log)]);
  },
  async verifyChain(): Promise<{ ok: boolean; brokenAt: string | null; entries: number }> {
    const { rows } = await be().query<{ doc: AuditLog }>(`select doc from super_admin_audit_logs order by at asc`);
    let prev = ""; let started = false; let n = 0;
    for (const r of rows) {
      const log = r.doc;
      if (!log.hash) { if (started) return { ok: false, brokenAt: log.id, entries: n }; continue; }
      started = true; n++;
      if (log.hash !== superAdminAuditEntryHash(prev, log) || (log.prevHash ?? "") !== prev) return { ok: false, brokenAt: log.id, entries: n };
      prev = log.hash;
    }
    return { ok: true, brokenAt: null, entries: n };
  },
  async recent(limit: number): Promise<AuditLog[]> {
    const { rows } = await be().query<{ doc: AuditLog }>(
      `select doc from super_admin_audit_logs order by at desc limit $1`, [limit]);
    return rows.map((r) => r.doc);
  },
  async count(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from super_admin_audit_logs`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Email delivery log — append-only, off-mirror, indexed by send time.
export const emailStore = {
  async add(msg: EmailMessage): Promise<void> {
    await be().query(
      `insert into emails(id, sent_at, tenant_id, doc) values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set doc = excluded.doc, sent_at = excluded.sent_at, tenant_id = excluded.tenant_id`,
      [msg.id, msg.sentAt, msg.tenantId ?? null, JSON.stringify(msg)]);
  },
  async recent(limit: number): Promise<EmailMessage[]> {
    const { rows } = await be().query<{ doc: EmailMessage }>(
      `select doc from emails order by sent_at desc limit $1`, [limit]);
    return rows.map((r) => r.doc);
  },
  /** Same as recent(), scoped to one tenant via the indexed tenant_id column
   *  (backfilled by the tenant-retrofit migration; new sends populate it via
   *  sendMail's optional tenantId param). */
  async recentForTenant(tenantId: string, limit: number): Promise<EmailMessage[]> {
    const { rows } = await be().query<{ doc: EmailMessage }>(
      `select doc from emails where tenant_id = $1 order by sent_at desc limit $2`, [tenantId, limit]);
    return rows.map((r) => r.doc);
  },
  async count(): Promise<number> {
    const { rows } = await be().query<{ n: string }>(`select count(*)::text as n from emails`);
    return Number(rows[0]?.n ?? 0);
  },
};

// Mirrors backup.ts's backupDir() (duplicated rather than imported to avoid a
// db.ts <-> backup.ts circular import in the startup-critical recovery path).
function resolveBackupDir(): string {
  if (process.env.BACKUP_DIR) return process.env.BACKUP_DIR;
  const dataDir = process.env.PGLITE_DIR;
  if (dataDir && dataDir !== "memory://") return path.join(path.dirname(dataDir), "backups");
  return path.join(process.cwd(), "backups");
}

// Signatures of the PGlite failure modes we can self-heal: on-disk data
// corruption, whether it surfaces as a normal Postgres error on read
// ("missing chunk number...") or as a hard WASM-runtime abort during
// Postgres's own startup/WAL-recovery (seen after a stale postmaster.pid
// retry — the lock is gone but the underlying data is still inconsistent).
// A stale lock alone (handled separately by openPglite's own retry) or a
// genuine schema/query bug should keep crashing loudly instead.
function looksLikeCorruption(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /missing chunk number|invalid page in block|could not read block|unexpected data beyond eof|invalid memory alloc request|xx001|aborted\(|runtimeerror/i.test(msg);
}

const OFF_MIRROR_RESTORERS: [string, (row: never) => Promise<void>][] = [
  ["snapshots", (r) => snapshotStore.add(r)],
  ["media_assets", (r) => mediaAssetStore.add(r)],
  ["answers", (r) => answerStore.upsert(r)],
  ["proctor_events", (r) => proctorStore.add(r)],
  ["audit_logs", (r) => auditStore.add(r)],
  ["super_admin_audit_logs", (r) => superAdminAuditStore.add(r)],
  ["emails", (r) => emailStore.add(r)],
  ["geofence_logs", (r) => geofenceStore.add(r)],
  ["reliability_samples", (r) => reliabilityStore.add(r)],
  ["reliability_daily_rollups", (r) => reliabilityRollupStore.upsert(r)],
];

/** Loads a full dump (as produced by dumpAll/runBackup) into the current
 *  (already-empty, already-schema'd) database. Shared by the manual CLI
 *  restore script and the automatic corruption recovery path below. */
async function restoreFromDump(data: Record<string, unknown[]>) {
  for (const { key } of TABLES) {
    (db.data[key] as unknown[]) = Array.isArray(data[key]) ? data[key] : [];
  }
  await db.write();
  // Off-mirror tables restore in original order — required for auditStore's
  // hash-chain to verify correctly.
  for (const [name, addFn] of OFF_MIRROR_RESTORERS) {
    const rows = Array.isArray(data[name]) ? data[name] : [];
    for (const row of rows) await addFn(row as never);
  }
}

/** Idempotent: creates every table (mirrored + off-mirror) and applies the
 *  in-place backfill SQL. Safe to call again against a freshly recreated,
 *  empty backend after a corruption quarantine. */
async function ensureSchema() {
  // Two copies of the app starting at once (a host restart overlapping the old process, or the
  // host spawning more than one) used to run these DDL statements concurrently, take table locks
  // in opposite order, and one of them crashed with "deadlock detected" (40P01). On managed
  // Postgres, run the whole thing under one advisory lock so the second copy waits its turn
  // (the work is idempotent, so it then finds nothing left to do), and retry if the deadlock
  // still happens against an older copy that doesn't take the lock.
  if (be().kind !== "postgres") return ensureSchemaSql((sql) => be().exec(sql));
  for (let attempt = 0; ; attempt++) {
    try {
      await be().transaction(async (tx) => {
        await tx.query("select pg_advisory_xact_lock(727002)");
        await ensureSchemaSql(async (sql) => { await tx.query(sql); });
      });
      return;
    } catch (e) {
      if ((e as { code?: string }).code !== "40P01" || attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1) + Math.random() * 500));
    }
  }
}

async function ensureSchemaSql(exec: (sql: string) => Promise<void>) {
  await exec(TABLES.map((t) => `CREATE TABLE IF NOT EXISTS ${t.table} (id text primary key, doc jsonb not null);`).join("\n"));

  // Dedicated, indexed snapshots table (not part of the mirror). The ALTER/UPDATE
  // steps migrate a pre-existing generic (id, doc) snapshots table in place.
  await exec([
    "CREATE TABLE IF NOT EXISTS snapshots (id text primary key, attempt_id text, at text, doc jsonb not null);",
    "ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS attempt_id text;",
    "ALTER TABLE snapshots ADD COLUMN IF NOT EXISTS at text;",
    "UPDATE snapshots SET attempt_id = doc->>'attemptId', at = doc->>'at' WHERE attempt_id IS NULL;",
    "CREATE INDEX IF NOT EXISTS snapshots_attempt_idx ON snapshots(attempt_id);",
    "CREATE INDEX IF NOT EXISTS snapshots_at_idx ON snapshots(at);",
  ].join("\n"));

  // Append-only log tables (also off-mirror). Migrate any pre-existing generic
  // (id, doc) table in place by adding/backfilling the ordering column.
  await exec([
    "CREATE TABLE IF NOT EXISTS audit_logs (id text primary key, at text, doc jsonb not null);",
    "ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS at text;",
    "UPDATE audit_logs SET at = doc->>'at' WHERE at IS NULL;",
    "CREATE INDEX IF NOT EXISTS audit_logs_at_idx ON audit_logs(at);",
    "CREATE TABLE IF NOT EXISTS super_admin_audit_logs (id text primary key, at text, doc jsonb not null);",
    "ALTER TABLE super_admin_audit_logs ADD COLUMN IF NOT EXISTS at text;",
    "UPDATE super_admin_audit_logs SET at = doc->>'at' WHERE at IS NULL;",
    "CREATE INDEX IF NOT EXISTS super_admin_audit_logs_at_idx ON super_admin_audit_logs(at);",
    "CREATE TABLE IF NOT EXISTS emails (id text primary key, sent_at text, doc jsonb not null);",
    "ALTER TABLE emails ADD COLUMN IF NOT EXISTS sent_at text;",
    "UPDATE emails SET sent_at = doc->>'sentAt' WHERE sent_at IS NULL;",
    "CREATE INDEX IF NOT EXISTS emails_sent_at_idx ON emails(sent_at);",
    // Backfill delivery metadata on emails predating real delivery (was a mirror loop).
    "UPDATE emails SET doc = jsonb_set(jsonb_set(doc, '{delivery}', '\"logged\"'), '{provider}', '\"mock\"') WHERE doc->>'delivery' IS NULL;",
    // Proctoring events — off-mirror, indexed by attempt + severity for integrity queries.
    "CREATE TABLE IF NOT EXISTS proctor_events (id text primary key, attempt_id text, severity text, at text, doc jsonb not null);",
    "ALTER TABLE proctor_events ADD COLUMN IF NOT EXISTS attempt_id text;",
    "ALTER TABLE proctor_events ADD COLUMN IF NOT EXISTS severity text;",
    "ALTER TABLE proctor_events ADD COLUMN IF NOT EXISTS at text;",
    "UPDATE proctor_events SET attempt_id = doc->>'attemptId', severity = doc->>'severity', at = doc->>'at' WHERE attempt_id IS NULL;",
    "CREATE INDEX IF NOT EXISTS proctor_events_attempt_idx ON proctor_events(attempt_id);",
    "CREATE INDEX IF NOT EXISTS proctor_events_severity_idx ON proctor_events(severity);",
    // Geofence GPS checks — off-mirror, indexed by registration + attempt.
    "CREATE TABLE IF NOT EXISTS geofence_logs (id text primary key, registration_id text, attempt_id text, at text, doc jsonb not null);",
    "CREATE INDEX IF NOT EXISTS geofence_logs_registration_idx ON geofence_logs(registration_id);",
    "CREATE INDEX IF NOT EXISTS geofence_logs_attempt_idx ON geofence_logs(attempt_id);",
    // Status & Reliability Center — raw health-check samples (short retention)
    // and their durable daily rollups, both off-mirror, indexed by (subsystem, time).
    "CREATE TABLE IF NOT EXISTS reliability_samples (id text primary key, subsystem text, at text, doc jsonb not null);",
    "CREATE INDEX IF NOT EXISTS reliability_samples_subsystem_at_idx ON reliability_samples(subsystem, at);",
    "CREATE TABLE IF NOT EXISTS reliability_daily_rollups (id text primary key, subsystem text, date text, doc jsonb not null);",
    "CREATE INDEX IF NOT EXISTS reliability_rollups_subsystem_date_idx ON reliability_daily_rollups(subsystem, date);",
    // Media assets (Language & Media Assessment module) — off-mirror, indexed by
    // exam so an exam's media can be bulk-cleaned when questions are deleted.
    "CREATE TABLE IF NOT EXISTS media_assets (id text primary key, exam_id text, at text, doc jsonb not null);",
    "CREATE INDEX IF NOT EXISTS media_assets_exam_idx ON media_assets(exam_id);",
    // Submitted answers — off-mirror, indexed by attempt.
    "CREATE TABLE IF NOT EXISTS answers (id text primary key, attempt_id text, doc jsonb not null);",
    "ALTER TABLE answers ADD COLUMN IF NOT EXISTS attempt_id text;",
    "UPDATE answers SET attempt_id = doc->>'attemptId' WHERE attempt_id IS NULL;",
    "CREATE INDEX IF NOT EXISTS answers_attempt_idx ON answers(attempt_id);",
    // Legacy grading-lifecycle backfill: answers predating awardedPoints get it
    // from their correctness × the question's points, and are marked auto-graded.
    "UPDATE answers a SET doc = jsonb_set(jsonb_set(jsonb_set(a.doc, '{awardedPoints}', to_jsonb(CASE WHEN a.doc->>'correct' = 'true' THEN COALESCE(NULLIF(q.doc->>'points','')::int, 0) ELSE 0 END)), '{gradedBy}', '\"auto\"'), '{needsReview}', 'false') FROM questions q WHERE a.doc->>'questionId' = q.id AND NOT (a.doc ? 'awardedPoints');",
  ].join("\n"));

  // The 7 off-mirror tables' tenant_id column (see TENANT_ID_TABLES below) must
  // exist unconditionally here, not only via backfillOffMirrorTenantId() — that
  // function only runs once, from the normal boot path, right after the first
  // Tenant is created. The disaster-recovery path (recoverFromLatestBackup)
  // calls ensureSchema() directly against a brand-new database and then
  // restores a dump straight into it; if these columns aren't guaranteed here
  // too, restoring rows written by tenant-aware store code (e.g. emailStore,
  // which writes a tenant_id column) fails outright on the very first row.
  // Runs last, after every one of these tables has just been created above.
  await exec(TENANT_ID_TABLES.map((t) => `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS tenant_id text;`).join("\n"));
}

// Off-mirror tables that need a tenant_id column — unlike the ensureSchema()
// backfills above (which extract a value already present in the JSON doc via
// doc->>'field'), tenantId doesn't exist in any doc yet: the backfill value
// is a brand-new literal (the tenant just created in initDb()), so this has
// to be a parameterized UPDATE, not a static string, and can only run once
// that tenant's id is known — called from initDb() right after Tenant #1 is
// created, not from ensureSchema() (which runs before db.data is populated).
const TENANT_ID_TABLES = ["snapshots", "answers", "proctor_events", "geofence_logs", "media_assets", "audit_logs", "emails"];
async function backfillOffMirrorTenantId(tenantId: string) {
  await be().exec(TENANT_ID_TABLES.map((t) =>
    `ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS tenant_id text;\nCREATE INDEX IF NOT EXISTS ${t}_tenant_idx ON ${t}(tenant_id);`,
  ).join("\n"));
  for (const t of TENANT_ID_TABLES) {
    await be().query(`UPDATE ${t} SET tenant_id = $1 WHERE tenant_id IS NULL`, [tenantId]);
  }
}

/** fs.renameSync, retried on EPERM/EBUSY — on Windows, PGlite's own just-closed
 *  WASM-backed file handles on its data directory don't necessarily release
 *  the instant its close() promise resolves (observed lag well past a second,
 *  not just a brief antivirus/indexer-scan blip), long enough to fail a
 *  whole-directory rename even though nothing application-level still holds
 *  it. Budgeted generously (up to ~10s) since this only runs once, during
 *  boot-time recovery, and the alternative is a hard crash right in the one
 *  code path whose entire purpose is self-healing instead of crash-looping. */
async function renameWithRetry(from: string, to: string, attempts = 20, delayMs = 500): Promise<void> {
  for (let i = 0; i < attempts; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (i === attempts - 1 || (code !== "EPERM" && code !== "EBUSY")) throw err;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

/** Only reachable for the embedded PGlite backend (see looksLikeCorruption
 *  call site). Quarantines the corrupted data directory, opens a fresh empty
 *  one, and restores the most recent automatic backup into it — so a host
 *  that SIGKILLed the process mid-write self-heals on the next boot instead
 *  of crash-looping forever. Returns the backup filename that was restored. */
async function recoverFromLatestBackup(): Promise<string> {
  const dataDir = process.env.PGLITE_DIR || path.join(__dirname, ".pgdata");
  const dir = resolveBackupDir();
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => f.startsWith("orcalis-backup-") && f.endsWith(".json.gz")).sort()
    : [];
  const latest = files[files.length - 1];
  if (!latest) {
    throw new Error(`Embedded database is corrupted and no backup was found in ${dir} to auto-recover from — manual intervention required.`);
  }
  const backupPath = path.join(dir, latest);
  console.error(`💥 Embedded database appears corrupted — auto-recovering from latest backup: ${backupPath}`);

  // backend may be null here — a hard WASM abort during PGlite's own startup
  // (e.g. corrupt WAL replay) can throw before createBackend() ever returns.
  if (backend) { await backend.close().catch(() => { /* already aborted — nothing more to close */ }); backend = null; }
  const quarantine = `${dataDir}.corrupted-${Date.now()}`;
  // Recovery data dir: normally the same path, reopened after the corrupted
  // one is quarantined aside. But a WASM-level abort (vs. a clean close) can
  // leave this same process holding a native file handle on dataDir for the
  // rest of its life — no amount of retrying frees it, only a full process
  // restart does. Rather than crash-loop forever on that, fall back to
  // recovering into a fresh sibling directory and leave the un-renamable one
  // in place for manual cleanup once nothing is using it anymore.
  let recoverDir = dataDir;
  if (fs.existsSync(dataDir)) {
    try {
      await renameWithRetry(dataDir, quarantine);
      console.error(`   Corrupted data quarantined at: ${quarantine}`);
    } catch (renameErr) {
      recoverDir = `${dataDir}.recovered-${Date.now()}`;
      console.error(`   Could not quarantine ${dataDir} (still locked by this process, likely from a WASM-level abort) — recovering into ${recoverDir} instead.`);
      console.error(`   Once this process is stopped, ${dataDir} is safe to delete manually.`);
    }
  }

  backend = await createBackend(recoverDir === dataDir ? undefined : recoverDir);
  await ensureSchema();

  const raw = await gunzipAsync(fs.readFileSync(backupPath));
  const { takenAt, data } = JSON.parse(raw.toString("utf8")) as { takenAt: string; data: Record<string, unknown[]> };
  console.error(`   Restoring backup taken at ${takenAt}...`);
  await restoreFromDump(data);
  // Real, durable, tamper-evident record of the recovery — the Status &
  // Reliability Center's Exam Impact Analysis queries for exactly this event
  // to ground its "exam integrity" verdict in something real rather than
  // asserting it blindly (see shared/types.ts's ExamImpactAnalysis).
  await auditStore.add({ id: nanoid(10), at: new Date().toISOString(), actorId: "system", actorName: "System", action: "db.recovered_from_backup", target: latest });
  console.error(`   Auto-recovery complete — restored ${latest}.`);
  cleanupOldRecoveryDirs(dataDir, recoverDir);
  return latest;
}

/** Best-effort sweep of this recovery's own past leftovers — every quarantined
 *  (`.corrupted-*`) or fallback (`.recovered-*`) sibling directory that
 *  recoverFromLatestBackup() has ever created and, until now, never cleaned
 *  up. Left unbounded, these accumulate indefinitely (observed: 27
 *  directories, 1.4GB, going back weeks, on this exact codebase) and the
 *  growing directory itself makes every subsequent recovery slower to boot —
 *  the opposite of what a self-healing path should do. Only removes
 *  directories older than an hour, so it can never touch the one just
 *  created this boot (`recoverDir`) or one still mid-use by another process;
 *  a directory a genuine concurrent process still holds open simply fails to
 *  delete and is left for next time, exactly like the original single-file
 *  quarantine fallback above already tolerates. Never throws — a failed
 *  cleanup is not a reason to fail a boot that has otherwise recovered. */
function cleanupOldRecoveryDirs(dataDir: string, recoverDir: string): void {
  try {
    const parent = path.dirname(dataDir);
    const prefix = path.basename(dataDir) + ".";
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const name of fs.readdirSync(parent)) {
      if (!name.startsWith(prefix)) continue;
      const full = path.join(parent, name);
      if (full === recoverDir) continue;
      try {
        if (fs.statSync(full).birthtimeMs >= cutoff) continue;
        fs.rmSync(full, { recursive: true, force: true });
      } catch { /* still locked or already gone — leave it for next time */ }
    }
  } catch { /* best-effort only; never fail the boot over this */ }
}

async function importLegacyJson(): Promise<boolean> {
  const legacy = path.join(__dirname, "data.json");
  if (!fs.existsSync(legacy)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(legacy, "utf8")) as Partial<Schema>;
    for (const { key } of TABLES) {
      if (Array.isArray(parsed[key])) (db.data[key] as unknown[]) = parsed[key] as unknown[];
    }
    await renameWithRetry(legacy, legacy + ".migrated"); // keep a backup, don't re-import
    return true;
  } catch {
    return false;
  }
}

export async function initDb() {
  // Corrupted on-disk data can surface at any point in this sequence — as a
  // hard WASM abort while PGlite/Postgres is still starting up and replaying
  // its WAL (openPglite's stale-lock retry gets past a false-positive lock,
  // but the data underneath can still be broken), or as a normal Postgres
  // error the first time a table is actually read. Either way, self-heal by
  // restoring the latest automatic backup rather than crash-looping — see
  // recoverFromLatestBackup(). Only attempted for the embedded backend;
  // managed Postgres failures should keep crashing loudly.
  const usingEmbedded = !process.env.DATABASE_URL;
  let recoveredFrom: string | null = null;
  try {
    backend = await createBackend();
    await ensureSchema();
    await db.read();
  } catch (err) {
    if (!usingEmbedded || !looksLikeCorruption(err)) throw err;
    recoveredFrom = await recoverFromLatestBackup();
  }

  // One-time migration from the previous lowdb JSON file, if the database is
  // empty (never applies after a backup recovery — that database isn't empty,
  // it's freshly restored).
  const empty = !recoveredFrom && TABLES.every((t) => (db.data[t.key] as unknown[]).length === 0);
  let imported = false;
  if (empty) imported = await importLegacyJson();

  // Schema migrations / backfills. Track whether anything actually changed so a
  // routine boot (e.g. the host waking the app from idle) skips the full-table
  // flush at the end — that flush is by far the most expensive part of startup.
  let changed = imported;

  for (const exam of db.data.exams) {
    if (!exam.enrollment) { exam.enrollment = "open"; changed = true; }
    const mergedLockdown = { ...DEFAULT_LOCKDOWN, ...(exam.lockdown ?? {}) };
    if (JSON.stringify(mergedLockdown) !== JSON.stringify(exam.lockdown ?? null)) {
      exam.lockdown = mergedLockdown;
      changed = true;
    }
  }
  const seededAt = new Date().toISOString();
  for (const reg of db.data.registrations) {
    if (!reg.createdAt) { reg.createdAt = seededAt; changed = true; }
    if (!reg.approval) { reg.approval = "confirmed"; changed = true; }
    // Encrypt biometric / ID media stored as plaintext before these fields were
    // encrypted at rest. Idempotent: encryptString skips already-encrypted values
    // and is a no-op when no DATA_ENCRYPTION_KEY is configured.
    if (typeof reg.verificationPhoto === "string") { const e = encryptString(reg.verificationPhoto); if (e !== reg.verificationPhoto) { reg.verificationPhoto = e; changed = true; } }
    if (typeof reg.idDocumentPhoto === "string") { const e = encryptString(reg.idDocumentPhoto); if (e !== reg.idDocumentPhoto) { reg.idDocumentPhoto = e; changed = true; } }
    if (Array.isArray(reg.roomScanPhotos) && reg.roomScanPhotos.length) {
      const orig = reg.roomScanPhotos;
      const enc = orig.map((s) => (typeof s === "string" ? encryptString(s) : s));
      if (enc.some((v, i) => v !== orig[i])) { reg.roomScanPhotos = enc; changed = true; }
    }
  }

  // Encrypt any user avatar/phone stored as plaintext before these fields were
  // encrypted at rest (idempotent; no-op without a DATA_ENCRYPTION_KEY).
  for (const u of db.data.users) {
    if (typeof u.avatarUrl === "string") { const e = encryptString(u.avatarUrl); if (e !== u.avatarUrl) { u.avatarUrl = e; changed = true; } }
    if (typeof u.phone === "string") { const e = encryptString(u.phone); if (e !== u.phone) { u.phone = e; changed = true; } }
  }

  // Encrypt any webhook secret stored as plaintext before this field was
  // encrypted at rest (idempotent; no-op without a DATA_ENCRYPTION_KEY).
  for (const s of db.data.settings) {
    for (const w of s.webhooks ?? []) {
      if (typeof w.secret === "string") { const e = encryptString(w.secret); if (e !== w.secret) { w.secret = e; changed = true; } }
    }
  }

  // Grading-lifecycle backfill for attempts created before this feature.
  // (Answer-level backfill runs as SQL in the answers table init above.)
  for (const att of db.data.attempts) {
    if (att.status === "submitted" && !att.gradingStatus) { att.gradingStatus = "released"; changed = true; }
  }
  // DLRMS backfill for books created before the resource-type/visibility/
  // versioning/engagement fields existed. Existing books were effectively
  // "live" already, so they become resourceType "eBook", status "published",
  // institution-wide visibility, version 1, zeroed counters.
  for (const book of db.data.books) {
    if (!book.resourceType) { book.resourceType = "eBook"; changed = true; }
    if (!book.visibility) { book.visibility = { scope: "institution", classIds: [], studentIds: [] }; changed = true; }
    if (!book.status) { book.status = "published"; changed = true; }
    if (book.canDownload === undefined) { book.canDownload = true; changed = true; }
    if (book.canPreview === undefined) { book.canPreview = true; changed = true; }
    if (book.version === undefined) { book.version = 1; changed = true; }
    if (book.viewCount === undefined) { book.viewCount = 0; changed = true; }
    if (book.downloadCount === undefined) { book.downloadCount = 0; changed = true; }
  }

  // Ensure the tenant's org-settings record exists; backfill new profile fields.
  // Before the tenant retrofit's migration runs (no tenants yet), this row is
  // keyed by the bootstrap constant "org" — the migration below renames it to
  // the newly-created tenant's id. On every later boot db.data.tenants[0]
  // already exists, so the lookup goes straight to the real key; falling back
  // to "org" only ever matters for that one first-ever boot.
  const existingTenant = db.data.tenants[0];
  let org = existingTenant
    ? db.data.settings.find((s) => s.id === existingTenant.id)
    : db.data.settings.find((s) => s.id === "org");
  if (!org) {
    org = {
      id: existingTenant?.id ?? "org", name: "Oriole", supportEmail: "support@orcalis.dev", website: "",
      timezone: "UTC", defaultPassingScore: 60, defaultProctored: true, autoConfirmEnrollment: false,
    };
    db.data.settings.push(org);
    changed = true;
  }
  if (!org.type) { org.type = "University"; changed = true; }
  if (!org.plan) { org.plan = "Starter"; changed = true; }
  if (org.accreditation === undefined) { org.accreditation = ""; changed = true; }
  if (org.phone === undefined) { org.phone = ""; changed = true; }
  if (org.address === undefined) { org.address = ""; changed = true; }
  if (!org.learningStructure) { org.learningStructure = { ...DEFAULT_LEARNING_STRUCTURE }; changed = true; }

  // Tenant retrofit — create the platform's first Tenant from the existing
  // org settings, then backfill tenantId onto every existing row of every
  // tenant-scoped collection. Only ever runs once (guarded by db.data.tenants
  // being empty); a fresh boot after this has already run skips straight
  // through. See the tenant-retrofit plan for the full design — this is
  // Phase A: additive only, every route still returns identical results
  // since exactly one Tenant exists.
  if (db.data.tenants.length === 0) {
    const tenant: Tenant = { id: nanoid(10), name: org.name, status: "active", createdAt: new Date().toISOString() };
    db.data.tenants.push(tenant);
    const tid = tenant.id;
    org.id = tid; // OrgSettings.id was the hardcoded constant "org" — now it's the owning tenant's id
    for (const u of db.data.users) if (!u.tenantId) u.tenantId = tid;
    for (const x of db.data.exams) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.questions) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.registrations) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.attempts) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.certificates) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.announcements) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.announcementReads) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.faculties) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.departments) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.programs) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.campuses) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.academicYears) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.classes) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.regradeRequests) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.books) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.readingProgress) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.resourceVersions) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.resourceBookmarks) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.resourceRatings) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.resourceDownloadLogs) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.customRoles) if (!x.tenantId) x.tenantId = tid;
    for (const x of db.data.supportTickets) if (!x.tenantId) x.tenantId = tid;
    changed = true;
    await backfillOffMirrorTenantId(tid);
    console.log(`🏫 Tenant retrofit: created "${tenant.name}" as the platform's first tenant (${tid}) and backfilled every existing row.`);
  }

  // Bootstrap a permanent admin account if one with this email doesn't exist.
  // Override via env in production (ADMIN_EMAIL / ADMIN_PASSWORD / ADMIN_NAME).
  // Only ever CREATES — never overwrites an existing account, so a password
  // changed later in-app is preserved.
  const adminEmail = (process.env.ADMIN_EMAIL || "jevisexcell024@gmail.com").trim();
  const adminName = process.env.ADMIN_NAME || "Administrator";
  const existingAdmin = db.data.users.find((u) => u.email.toLowerCase() === adminEmail.toLowerCase());
  if (!existingAdmin) {
    // Never ship a hardcoded password. Use ADMIN_PASSWORD when provided, otherwise
    // generate a strong random one and print it ONCE so the operator can sign in
    // and change it immediately.
    const providedPw = process.env.ADMIN_PASSWORD;
    const adminPassword = providedPw || randomBytes(18).toString("base64url");
    db.data.users.push({
      id: nanoid(10),
      tenantId: db.data.tenants[0].id,
      email: adminEmail,
      name: adminName,
      role: "admin",
      passwordHash: bcrypt.hashSync(adminPassword, BCRYPT_COST),
    } as User);
    changed = true;
    console.log(`👤 Bootstrapped admin account: ${adminEmail}`);
    if (!providedPw) {
      console.log(`🔑 One-time admin password (set ADMIN_PASSWORD to choose your own): ${adminPassword}`);
      console.log("   Sign in and change it right away.");
    }
  } else if (process.env.ADMIN_RESET_PASSWORD === "1" && process.env.ADMIN_PASSWORD) {
    // Explicit emergency reset — locked behind a second env var (ADMIN_RESET_PASSWORD=1)
    // on top of ADMIN_PASSWORD alone, so a stale ADMIN_PASSWORD left over from initial
    // setup can never silently overwrite a password changed later in-app. Meant to be
    // set for exactly one restart, then removed.
    existingAdmin.passwordHash = bcrypt.hashSync(process.env.ADMIN_PASSWORD, BCRYPT_COST);
    changed = true;
    console.log(`🔑 Admin password for ${adminEmail} force-reset via ADMIN_RESET_PASSWORD. Remove that env var now.`);
  }

  // Bootstrap the first Super Admin account — SUPER_ADMIN_EMAIL / _PASSWORD /
  // _NAME. Unlike the tenant admin bootstrap above, there is NO hardcoded
  // fallback email: this is the platform's most powerful account, so bootstrap
  // is skipped entirely (loudly) rather than guessing an identity for it.
  // Same only-ever-CREATES guarantee, same never-a-hardcoded-password rule.
  const superAdminEmail = process.env.SUPER_ADMIN_EMAIL?.trim();
  if (!superAdminEmail) {
    console.warn("⚠️  SUPER_ADMIN_EMAIL is not set — no Super Admin account exists yet. Set SUPER_ADMIN_EMAIL (and optionally SUPER_ADMIN_PASSWORD) and restart to bootstrap one.");
  } else {
    const superAdminName = process.env.SUPER_ADMIN_NAME || "Super Admin";
    const existingSuperAdmin = db.data.superAdmins.find((s) => s.email.toLowerCase() === superAdminEmail.toLowerCase());
    if (!existingSuperAdmin) {
      const providedPw = process.env.SUPER_ADMIN_PASSWORD;
      const superAdminPassword = providedPw || randomBytes(18).toString("base64url");
      db.data.superAdmins.push({
        id: nanoid(10),
        email: superAdminEmail,
        name: superAdminName,
        passwordHash: bcrypt.hashSync(superAdminPassword, BCRYPT_COST),
        createdAt: new Date().toISOString(),
        mustChangePassword: true,
      });
      changed = true;
      console.log(`👑 Bootstrapped Super Admin account: ${superAdminEmail}`);
      if (!providedPw) {
        console.log(`🔑 One-time Super Admin password (set SUPER_ADMIN_PASSWORD to choose your own): ${superAdminPassword}`);
        console.log("   Sign in at /super-admin/login and change it right away.");
      }
    } else if (process.env.SUPER_ADMIN_RESET_PASSWORD === "1" && process.env.SUPER_ADMIN_PASSWORD) {
      existingSuperAdmin.passwordHash = bcrypt.hashSync(process.env.SUPER_ADMIN_PASSWORD, BCRYPT_COST);
      existingSuperAdmin.mustChangePassword = true;
      changed = true;
      console.log(`🔑 Super Admin password for ${superAdminEmail} force-reset via SUPER_ADMIN_RESET_PASSWORD. Remove that env var now.`);
    }
  }

  if (changed) await db.write();
  console.log(`🗄️  Storage backend: ${be().kind}${imported ? " (migrated legacy data.json)" : ""}${changed ? "" : " (clean boot, no migration flush)"}`);
}
