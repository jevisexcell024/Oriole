// Domain types shared between the API server and the React client.

import type { GradeScale, GradeBand } from "./grades.ts";
export type { GradeScale, GradeBand } from "./grades.ts";

export type Role = "candidate" | "admin" | "facilitator" | "proctor";

/** A real, individually-visible/revocable login session — one row per issued
 *  JWT (embedded as its `sid` claim), for both tenant users and Super Admins
 *  (distinguished by `ownerType`, one table rather than two parallel ones).
 *  tokenVersion (on User/SuperAdmin) already does "revoke everything at once";
 *  this is the finer-grained "see my devices, kill just this one" layer on
 *  top of it — checked against the in-memory mirror on every request, same
 *  cost as the existing user/tenant lookups, not an extra DB round-trip. */
/** One real, persisted platform notification — the single source of truth
 *  across every category, instead of a separate ad-hoc system per module.
 *  One row per actual recipient (not a broadcast row with per-user read
 *  tracking) — simpler, and correct for every real trigger this app has. */
export interface PlatformNotification {
  id: string;
  recipientType: "user" | "superAdmin";
  recipientId: string;
  category: "system" | "maintenance" | "security" | "billing" | "tenant" | "license";
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  link?: string;
  createdAt: string;
  readAt?: string | null;
}

export interface AuthSession {
  id: string;
  ownerType: "user" | "superAdmin";
  ownerId: string;
  userAgent: string;
  ip: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt?: string | null;
}

/** One school/organization on the platform — the unit every tenant-scoped
 *  record (User, Exam, ...) belongs to. Named "Tenant" rather than
 *  "Institution" because that word already means the internal structure of
 *  a single school (Faculty/Department/Program/Campus/AcademicYear, see
 *  below) — reusing it for the multi-tenant customer concept would collide.
 *  Managed exclusively by Super Admins, never by a tenant's own admins. */
export interface Tenant {
  id: string;
  name: string;
  status: "active" | "suspended";
  createdAt: string;
  /** The subscription plan this school is on — unset means no plan has ever
   *  been assigned (a pre-Licensing-feature tenant, or one created outside
   *  the license-key flow). Assigned manually by a Super Admin or via
   *  redeeming a LicenseKey; there is no in-app payment processor, so a
   *  "subscription" here is a billing-tier label the platform operator
   *  tracks and enforces, not a live payment integration. */
  planId?: string | null;
  licenseStatus?: "trial" | "active" | "expired";
  /** null = never expires (e.g. a manually-assigned permanent plan). */
  licenseExpiresAt?: string | null;
}

/** A named usage cap. null on any field means "unlimited" for that
 *  dimension — deliberately not 0, which would mean "allowed none". */
export interface PlanLimits {
  maxStudents: number | null;
  maxStaff: number | null;
  maxActiveExams: number | null;
}

/** A subscription tier a Super Admin defines and assigns to schools —
 *  platform-global, not tenant-scoped (Plans are the platform operator's own
 *  product catalog, not something any tenant owns or can see the internals
 *  of beyond their own assigned plan's limits). */
export interface Plan {
  id: string;
  name: string;
  /** Short, stable identifier for external reference (invoices, support
   *  tickets) — auto-derived from name if not set explicitly, never changes
   *  once created even if the plan is later renamed. */
  code: string;
  description?: string;
  limits: PlanLimits;
  /** Bullet points shown on the plan's pricing card — operator-authored,
   *  purely descriptive (not enforced anywhere, unlike `limits`). */
  features?: string[];
  /** Manually set by the operator — there is no payment processor, so this
   *  is what the operator has agreed to charge, not a live billing amount.
   *  null = price not set (e.g. a free or fully-custom-quote tier); the MRR/
   *  ARR shown on the Plans dashboard are computed honestly from these
   *  values × real plan assignments, never fabricated. */
  priceMonthly?: number | null;
  priceYearly?: number | null;
  currency?: string;
  /** Archived plans are hidden from "assign a plan" pickers but stay
   *  resolvable for tenants already on them — never delete a plan a tenant
   *  references, the same reason CustomRole soft-deletes. */
  archived?: boolean;
  createdAt: string;
}

/** A redeemable code that activates a Plan on a school — either a brand-new
 *  school created through redemption, or an upgrade/renewal applied to an
 *  existing one. Platform-global (Super-Admin-issued), single-use unless
 *  explicitly reused (maxRedemptions), matching how a real license key
 *  works for offline/manual distribution. */
export interface LicenseKey {
  id: string;
  code: string;
  planId: string;
  note?: string;
  /** How many times this code may be redeemed — almost always 1; a batch
   *  code (e.g. for a reseller) can set this higher. */
  maxRedemptions: number;
  /** Tenant ids that have redeemed this code, most recent last. */
  redeemedByTenantIds: string[];
  /** The code itself can expire before ever being redeemed. */
  expiresAt?: string | null;
  createdAt: string;
  createdBySuperAdminId: string;
  revokedAt?: string | null;
}

/** A prospective school's inbound signup request, submitted through the
 *  public "Request Access" form (no auth) — the only path to a new tenant
 *  besides a Super Admin creating one directly. Reviewed by a Super Admin
 *  Owner, who either approves it (which creates the real Tenant + first
 *  admin account, same as the direct-create flow) or rejects it with a
 *  reason. Platform-global, not tenant-scoped — there is no tenant yet. */
export interface TenantRequest {
  id: string;
  schoolName: string;
  contactName: string;
  contactEmail: string;
  contactPhone?: string;
  /** Free-text context the requester supplied — expected student count,
   *  current tooling, timeline, etc. Not required. */
  message?: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  reviewedAt?: string | null;
  reviewedBySuperAdminId?: string | null;
  reviewedBySuperAdminName?: string | null;
  rejectionReason?: string | null;
  /** Set once approved — the real Tenant this request became. */
  approvedTenantId?: string | null;
}

export interface User {
  id: string;
  /** The school/organization this account belongs to. Every account is
   *  single-tenant today (one row, backfilled at migration) — see
   *  server/tenant.ts and the tenant-retrofit plan for the isolation model
   *  this enables. */
  tenantId?: string;
  email: string;
  passwordHash: string;
  name: string;
  role: Role;
  avatarUrl?: string;
  // Optional student-profile fields (managed in the Students table).
  gender?: string;
  age?: number | null;
  studentClass?: string;
  phone?: string;
  /** Org-structure links (Faculty/Department/Program/Campus — see shared/types.ts's
   *  Institution structure section below). Optional and independent of each other;
   *  added so demographic/org-level analytics can group students by where they
   *  actually study, not just by the free-text `studentClass` label above. */
  departmentId?: string | null;
  programId?: string | null;
  /** Accommodation: extra minutes added to every exam deadline for this student. */
  accommodationsExtraMinutes?: number;
  // Consecutive-day activity streak (days the student opened their portal).
  streak?: number;
  lastActiveDay?: string | null; // UTC YYYY-MM-DD of the most recent active day
  /** Per-channel notification preferences (self-managed in account settings). */
  notificationPrefs?: NotificationPrefs;
  // ── Two-factor authentication (TOTP authenticator app) ──
  twoFactorEnabled?: boolean;
  /** Active base32 secret (server-only, never sent to the client). Encrypted at
   *  rest with DATA_ENCRYPTION_KEY when configured — this is a long-lived
   *  credential equivalent to a password, so a DB leak must not hand over every
   *  user's second factor in plaintext. */
  twoFactorSecret?: string | null;
  /** Secret awaiting first-code confirmation during setup. Same at-rest encryption as twoFactorSecret. */
  twoFactorPending?: string | null;
  twoFactorBackupCodes?: string[];   // bcrypt-hashed one-time recovery codes
  /** The 30s TOTP step index of the last code accepted at login, so a captured
   *  code can't be replayed a second time within its validity window. */
  twoFactorLastStep?: number | null;
  /** Session epoch: bumped to invalidate all existing tokens for this user
   *  (logout, password change, admin reset). Tokens carry the value they were
   *  issued with; a mismatch means the session has been revoked. */
  tokenVersion?: number;
  /** Fingerprints (hash of IP + user agent) of devices this account has
   *  successfully logged in from before, newest first, capped at 10. A login
   *  from an unrecognized fingerprint triggers a "new sign-in" email alert. */
  knownDevices?: { fingerprint: string; lastSeenAt: string }[];
  /** Microsoft account this user signed in with ("<tenant>:<object id>"), linked on their first SSO
   *  sign-in. After that only this exact Microsoft identity can use SSO for the account. */
  ssoSubject?: string;
  /** Set whenever a student is issued a password they didn't choose (initial
   *  invite, bulk import, resend, or an admin-driven reset) — forces them
   *  through a one-time password-setup screen on their next login before they
   *  can reach anything else. Cleared the moment they complete it. This is a
   *  narrow, self-clearing exception to the rule that candidates can't change
   *  their own password (see POST /api/me/password) — that rule still applies
   *  to every password change after this first one. */
  mustChangePassword?: boolean;
  /** Optional custom role (see CustomRole below), assignable on top of the base
   *  `role`. Additive only: existing requireRole()/requireRoles() checks still
   *  gate on `role` alone, unaffected by this field. */
  customRoleId?: string | null;
  /** If set and in the past, the custom role assignment above is treated as
   *  expired (falls back to no extra permissions) without needing a cron job —
   *  checked lazily wherever permissions are resolved. */
  roleExpiresAt?: string | null;
}

/** Platform-operator identity for the Super Admin console — deliberately NOT a
 *  5th `Role` literal or a flag on `User`. Tenant accounts and super-admin
 *  accounts share no table, no session cookie, and no JWT signing key (see
 *  server/superAdminAuth.ts); a compromise of one can never reach the other.
 *  v1 has no internal role tiers (Owner/Support/Security/etc. from the spec
 *  are deferred) — every super admin is equally privileged for now. */
export interface SuperAdmin {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  createdAt: string;
  tokenVersion?: number;
  /** Same self-clearing semantics as User.mustChangePassword — forces the
   *  bootstrap one-time password to be rotated before anything else is reachable. */
  mustChangePassword?: boolean;
  /** Revokes access without deleting the account (preserves audit-trail
   *  continuity — every past action still resolves to a real name). Checked
   *  at both login and session-verification time; a disabled account is
   *  treated identically to a nonexistent one for login-response purposes,
   *  so revocation status is never leaked via the error message. */
  disabled?: boolean;
  /** Unset (every pre-existing/bootstrap account) is treated as "owner" —
   *  the platform never silently downgrades an existing operator's access.
   *  "support" can do the day-to-day (impersonate, export, tickets,
   *  maintenance, view everything) but not the handful of actions that are
   *  either irreversible or expand who has platform-level access: deleting
   *  a tenant's data, creating/suspending tenants, managing Super Admin
   *  team members, and issuing/revoking license keys. See requireSuperAdminOwner. */
  role?: "owner" | "support";
  // ── Two-factor authentication (TOTP authenticator app) — same shape and
  // at-rest encryption as User's below; a platform-operator account is at
  // least as sensitive as any tenant account, so it gets the same real
  // second factor, not a weaker or fabricated one. ──
  twoFactorEnabled?: boolean;
  twoFactorSecret?: string | null;
  twoFactorPending?: string | null;
  twoFactorBackupCodes?: string[];
  twoFactorLastStep?: number | null;
}

/** Client-facing DTO for SuperAdmin — no passwordHash, mirrors SafeUser below. */
export interface SafeSuperAdmin {
  id: string;
  email: string;
  name: string;
  mustChangePassword?: boolean;
  role: "owner" | "support";
  twoFactorEnabled?: boolean;
}

/** Row shape for the Super Admin team list — unlike SafeSuperAdmin (which is
 *  "who am I"), this is "who else has access", so it includes disabled. */
export interface SuperAdminSummary {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  mustChangePassword: boolean;
  disabled: boolean;
  role: "owner" | "support";
}

/** Singleton (single row, id: "platform") — when enabled, the maintenance
 *  gate middleware (server/index.ts) returns 503 for every tenant-facing
 *  /api/* route, leaving only /api/super-admin/* and /api/status/* reachable.
 *  This is real enforcement, not a cosmetic banner: it blocks login, exam
 *  delivery, everything, for every tenant user until a Super Admin turns it
 *  back off. */
export interface PlatformMaintenance {
  id: "platform";
  enabled: boolean;
  message: string;
  updatedAt: string;
  updatedBy: string;
}

/** Singleton (single row, id: "platform") — the accent color a newly-created
 *  or never-customized tenant's Admin console uses. A tenant's own
 *  OrgSettings.brandColor, when set, wins over this. Changing this later
 *  re-themes every tenant that never set their own color, by design — it's
 *  a live default, not a one-time seed value. */
export interface PlatformBranding {
  id: "platform";
  defaultBrandColor: string;
  updatedAt: string;
  updatedBy: string;
}

/** A maintenance window scheduled in advance — the platform-wide "Maintenance
 *  Mode" toggle above is manual/immediate; this is its scheduled counterpart.
 *  A 60s sweep (server/index.ts) flips PlatformMaintenance on/off as each
 *  window's startAt/endAt is reached. */
export interface MaintenanceWindow {
  id: string;
  startAt: string;
  endAt: string;
  message: string;
  status: "scheduled" | "active" | "completed" | "cancelled";
  createdAt: string;
  createdBy: string;
}

/** A Super Admin override for one curated outbound-email flow (see
 *  server/emailTemplates.ts for the default catalog and render logic).
 *  Deliberately scoped to just subject + the intro paragraph, not full HTML —
 *  the surrounding branded envelope (tables, CTA button, footer) stays fixed
 *  so an edited template can't accidentally break layout or repoint a link. */
export interface EmailTemplate {
  id: string; // matches an EMAIL_TEMPLATE_DEFS key, e.g. "account.setup_link"
  subject: string;
  intro: string;
  updatedAt: string;
  updatedBy: string;
}

export type SupportTicketStatus = "open" | "in_progress" | "resolved" | "closed";

export interface SupportTicketMessage {
  id: string;
  authorType: "tenant" | "superadmin";
  authorName: string;
  body: string;
  at: string;
}

/** Platform support, not internal school support — for a tenant admin to
 *  reach the platform operator (Super Admin), not for candidates to reach
 *  their school. Single-tenant today, so every ticket is visible to every
 *  admin with system.settings — the same "one team" visibility audit logs
 *  already have, not a per-user inbox. */
export interface SupportTicket {
  id: string;
  tenantId?: string;
  subject: string;
  status: SupportTicketStatus;
  createdBy: { id: string; name: string; email: string };
  createdAt: string;
  updatedAt: string;
  messages: SupportTicketMessage[];
}

/** A named, admin-defined bundle of fine-grained permissions (see
 *  shared/permissions.ts) that can be assigned to a staff member via
 *  User.customRoleId, on top of their base `role`. */
export interface CustomRole {
  id: string;
  tenantId?: string;
  name: string;
  description?: string;
  /** Permission keys from shared/permissions.ts granted directly by this role
   *  (in addition to whatever it inherits via parentRoleId). */
  permissions: string[];
  /** Either another CustomRole's id, or a synthetic "system:admin" /
   *  "system:facilitator" / "system:proctor" id (see systemParentId in
   *  shared/permissions.ts) to inherit a system role's default bundle. */
  parentRoleId?: string | null;
  /** Optional organizational scope this role is intended for (informational —
   *  shown in the UI to help admins pick the right role; not yet enforced as a
   *  data-access boundary by any endpoint). */
  scope?: { facultyId?: string | null; departmentId?: string | null; campusId?: string | null } | null;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
}

export interface NotificationPrefs {
  announcements?: boolean;
  results?: boolean;
  reminders?: boolean;
}

export type QuestionType =
  | "mcq"          // single correct choice
  | "multi_select" // multiple correct choices (all-or-nothing)
  | "true_false"
  | "short"        // short text, auto-graded against accepted answers
  | "numeric"      // number, auto-graded within a tolerance
  | "essay"        // long text, manually graded
  | "code"         // code, manually graded
  | "matching"     // match each left prompt to its correct right value
  | "ordering"     // arrange items into the correct sequence
  | "cloze"        // fill-in-the-blank(s) — ___ markers in the prompt
  | "hotspot"      // click the correct region of an image
  | "file_upload"  // upload a file as the answer — manually graded
  | "parameterized" // numeric, with random per-candidate variables substituted into the prompt
  | "media_comprehension"; // show a stimulus (audio/video/image/pdf/passage), answer in some other format (see `answerFormat`)

export interface Question {
  id: string;
  tenantId?: string;
  examId: string;
  type: QuestionType;
  prompt: string;
  options?: string[]; // for mcq / multi_select / true_false
  correctAnswer: string; // option text, "true"/"false", numeric value, or accepted short answer
  /** Extra accepted answers for short-response questions (case-insensitive). */
  acceptedAnswers?: string[];
  /** Correct option set for multi_select (all must be picked, none extra). */
  correctAnswers?: string[];
  /** Accepted +/- tolerance for numeric questions (default 0 = exact). */
  tolerance?: number;
  /** Rubric for manually-graded (essay/code) questions. When set, points = sum of criteria. */
  rubric?: RubricCriterion[];
  /** Section this question belongs to (null/undefined = ungrouped). */
  sectionId?: string | null;
  /** Authoring difficulty label (organisational; shown in the builder). */
  difficulty?: "easy" | "medium" | "hard";
  /** Explanation shown to candidates after their result is released (the "why"). */
  explanation?: string;
  /** Topic tags — drive blueprint assembly, bank filtering and item grouping. */
  tags?: string[];
  /** Matching pairs — each left prompt maps to its correct right value. */
  matchPairs?: { left: string; right: string }[];
  /** Ordering — the items written in their CORRECT sequence (served shuffled). */
  sequence?: string[];
  /** Cloze — accepted answers for each blank, in order (blanks are `___` in the prompt). */
  blanks?: string[][];
  /** Hotspot — background image (data URL) the candidate clicks on. */
  imageUrl?: string;
  /** Hotspot — correct regions as %-rectangles {x,y,w,h} (0..100). A click inside any one scores. */
  hotspots?: { x: number; y: number; w: number; h: number }[];
  points: number;
  /** Last edit time (ISO). If a question is edited after an attempt started,
   *  that question's answer is voided (recorded blank) at submission. */
  updatedAt?: string;
  /** Language for `code` questions (used by the Monaco editor + runner). */
  codeLanguage?: string;
  /** Starter code shown in the editor for `code` questions. */
  starterCode?: string;
  /** Test cases for `code` questions: stdin → expected stdout (trimmed compare). */
  testCases?: { input: string; expected: string }[];
  /** Parameterized — variables randomised per candidate and substituted into the prompt as {name}. */
  paramVariables?: { name: string; min: number; max: number; decimals: number }[];
  /** Parameterized — formula (in the variable names) used to compute the correct answer, e.g. "d/t". */
  paramFormula?: string;
  /** Parameterized — accepted +/- tolerance on the computed answer (default 0 = exact). */
  paramTolerance?: number;

  // ── Media comprehension (Language & Media Assessment module, Phase 2) ──
  /** What stimulus this question shows the candidate. */
  mediaKind?: "audio" | "video" | "image" | "pdf" | "passage";
  /** Uploaded media_assets refs (server-stored, never embedded inline). Multiple = multi-image / side-by-side. */
  mediaAssetIds?: string[];
  /** Escape hatch for long-form audio/video that shouldn't be stored inline — mirrors Book.externalUrl. */
  mediaExternalUrl?: string;
  /** Rich text passage content — only set on the "owner" question when mediaKind === "passage". */
  passageText?: string;
  /** Links this question to a shared passage owned by another question (see passageText). Independently scored. */
  passageGroupId?: string;
  mediaConfig?: {
    allowSeek?: boolean;
    /** 0 = unlimited replays. */
    replayLimit?: number;
    autoplay?: boolean;
    playbackSpeedControl?: boolean;
    /** Seconds of countdown shown before playback starts. */
    countdownSeconds?: number;
    /** Best-effort client-side deterrent — this app can't truly prevent downloads from a web page. */
    preventDownload?: boolean;
    /** Uploaded .vtt media_assets ref for video subtitles. */
    subtitlesAssetId?: string;
  };
  /** Which existing answer format/grading path this media_comprehension question uses. */
  answerFormat?: "mcq" | "multi_select" | "short" | "numeric" | "essay" | "matching" | "cloze";
}

/** A stored media blob (image/audio/video/pdf) referenced by a media_comprehension question.
 *  Off-mirror, base64 data URL — same storage model as file_upload answers, just its own table
 *  so large blobs never sit in the in-memory `questions` mirror. */
export interface MediaAsset {
  id: string;
  kind: "audio" | "video" | "image" | "pdf";
  mime: string;
  sizeBytes: number;
  dataUrl: string;
  uploadedBy: string;
  uploadedAt: string;
  examId: string;
}

export interface RubricCriterion {
  id: string;
  label: string;
  maxPoints: number;
}

/** An approved physical exam location — a candidate inside its radius may begin the exam. */
export interface GeofenceCenter {
  id: string;
  label: string;
  lat: number;
  lng: number;
  radiusM: number;
}

/** Per-exam lockdown rules an institution can toggle. */
export interface LockdownConfig {
  fullscreen: boolean;        // require fullscreen, block exam when exited
  blockCopyPaste: boolean;    // disable copy/cut/paste/selection/right-click
  blockShortcuts: boolean;    // block risky keyboard shortcuts (devtools, print, etc.)
  tabSwitchDetection: boolean;// flag tab switches / focus loss / minimise
  blockSecondScreen?: boolean;// block the exam when a second / extended display is detected (vs flag-only)
  webcam: boolean;            // require camera for proctoring
  faceMonitoring: boolean;    // continuous face-presence checks
  requireIdentity: boolean;   // collect student ID / registration number at check-in
  requireIdDocument?: boolean;// capture a photo of a physical photo-ID at check-in for the proctor to verify
  audioMonitoring?: boolean;  // listen for sustained talking/noise during the exam and flag it
  requireRoomScan?: boolean;  // capture a short webcam room scan at check-in for the proctor
  /** Require the candidate to type the exam's code at check-in before it lets them start.
   *  Not an access-control mechanism (the code is already visible in the check-in
   *  response) — a deliberate confirmation step so a candidate can't accidentally start
   *  the wrong exam, and so a proctor can pace a room by only revealing the code when
   *  everyone should begin together. Verified server-side too, not just client-side. */
  requireExamCode?: boolean;
  requireAgreement: boolean;  // require accepting exam rules + integrity policy
  violationLimit: number;     // auto-submit after N violations (0 = zero tolerance, submit on first violation)

  // ── Geofencing (restrict the exam to approved physical locations) ──
  requireGeofence?: boolean;
  /** Approved locations — a candidate inside ANY one of these may begin the exam. */
  geofenceCenters?: GeofenceCenter[];
  /** Maximum acceptable GPS error, in metres. Entry is blocked above this until accuracy improves. */
  geofenceMinAccuracyM?: number;
  /** Re-check location periodically DURING the exam, not just at entry (Phase 2). */
  geofenceContinuousMonitoring?: boolean;
  /** How often the candidate's browser re-checks GPS while the exam is running, in seconds. */
  geofenceCheckIntervalSec?: number;
  /** Seconds a candidate may remain outside every approved area before the exit policy applies. */
  geofenceGraceSeconds?: number;
  /** What happens once the grace period expires while the candidate is still outside every
   *  approved area — from most to least lenient: warn (log only), pause (freeze the timer
   *  until they return), lock (block the exam UI but keep the timer running), auto_submit /
   *  terminate (end the exam; both call the same force-submit path, worded differently). */
  geofenceExitPolicy?: "warn" | "pause" | "lock" | "auto_submit" | "terminate";

  // ── Safe Exam Browser (hard, OS-level lockdown) ──
  // When on, the exam can ONLY be taken inside Safe Exam Browser: the server
  // rejects any attempt/answer/submit request that doesn't carry a valid SEB
  // Config Key or Browser Exam Key hash. This is what actually prevents
  // screenshots/screen-recording/app-switching, which a web page alone cannot.
  requireSafeExamBrowser?: boolean;
  /** The exam can only be taken in the Oriole Exam Browser (the Windows app in /oriole-browser). The server rejects any request
   *  that doesn't carry the app's proof (see server/lockedBrowser.ts). With Safe Exam Browser also required, either one passes. */
  requireOrioleBrowser?: boolean;
  /** Config Key(s) from the SEB Config Tool (SHA256 hex). Any one matching passes. */
  sebConfigKeys?: string[];
  /** Optional Browser Exam Key(s) (SHA256 hex) — pins to a specific SEB build. */
  sebBrowserExamKeys?: string[];
  /** Link that launches this exam in SEB — a `seb(s)://` URL or an https link to the `.seb` config file. */
  sebLaunchUrl?: string;

  // ── Calculator (in-app only — never the OS calculator) ──
  calculatorEnabled?: boolean;
  calculatorType?: "basic" | "scientific";
  calculatorPosition?: "floating" | "sidebar";
  /** Off = the calculator only accepts button clicks, no keyboard digit/operator input. */
  calculatorAllowKeyboard?: boolean;
  /** Keep a scrollable list of past operations inside the calculator itself (client-only, never persisted server-side). */
  calculatorSaveHistory?: boolean;
  /** Keep the calculator's current display/value when the candidate navigates between questions. */
  calculatorRememberState?: boolean;

  // ── Power Management (Screen Wake Lock) ──
  /** Request the browser's Screen Wake Lock while the exam is in progress, released on submit/exit. */
  wakeLockEnabled?: boolean;
  /** What to do if the browser doesn't support the Wake Lock API at all (detected once, at exam start). */
  wakeLockFailureAction?: "continue" | "warn" | "notify_invigilator";
  /** What to do once the candidate's device appears to have been asleep/inactive and has now resumed. */
  wakeLockResumeAction?: "continue" | "pause" | "auto_submit" | "flag";
}

export const DEFAULT_LOCKDOWN: LockdownConfig = {
  fullscreen: true,
  blockCopyPaste: true,
  blockShortcuts: true,
  tabSwitchDetection: true,
  blockSecondScreen: true,
  webcam: true,
  faceMonitoring: true,
  requireIdentity: true,
  requireAgreement: true,
  violationLimit: 2,
  requireGeofence: false,
  geofenceCenters: [],
  geofenceMinAccuracyM: 20,
  geofenceContinuousMonitoring: false,
  geofenceCheckIntervalSec: 60,
  geofenceGraceSeconds: 120,
  geofenceExitPolicy: "warn",
  requireSafeExamBrowser: false,
  requireOrioleBrowser: false,
  sebConfigKeys: [],
  sebBrowserExamKeys: [],
  sebLaunchUrl: "",
  calculatorEnabled: false,
  calculatorType: "basic",
  calculatorPosition: "floating",
  calculatorAllowKeyboard: true,
  calculatorSaveHistory: false,
  calculatorRememberState: true,
  wakeLockEnabled: false,
  wakeLockFailureAction: "warn",
  wakeLockResumeAction: "continue",
};

export interface Exam {
  id: string;
  tenantId?: string;
  title: string;
  code: string;
  description: string;
  durationMinutes: number;
  passingScore: number; // percentage
  proctored: boolean;
  status: "draft" | "published";
  /** Practice exams are self-assessment only — ungraded toward records, no certificate. */
  practice?: boolean;
  /** "open" = every candidate sees it; "assigned" = only assigned candidates. */
  enrollment: "open" | "assigned";
  lockdown: LockdownConfig;
  /** Subject this exam belongs to (used to group analytics & exam listings). */
  subject?: string;
  /** Optional cover image (data URL) shown on exam cards. */
  coverImage?: string | null;
  /** Study materials / resources surfaced to candidates on the exam page. */
  resources?: { label: string; url: string }[];
  /** Optional availability window set in the Scheduler (ISO datetimes). */
  availableFrom?: string | null;
  availableUntil?: string | null;
  // ── Question delivery (per-attempt randomization) ──
  /** Shuffle question order per attempt (default true). */
  shuffleQuestions?: boolean;
  /** Shuffle answer-option order per attempt (default true). */
  shuffleOptions?: boolean;
  /** Draw a random subset of this many questions per attempt (null/0 = serve all). */
  questionsPerAttempt?: number | null;
  // ── Marking scheme ──
  /** Fraction of a question's points deducted for a wrong objective answer (0 = off). */
  negativeMarking?: number;
  /** Award proportional partial credit on multi-select questions. */
  partialCredit?: boolean;
  // ── Grade scaling & boundaries ──
  /** Curve applied to every raw score on this exam (add points / multiply factor). */
  gradeScale?: GradeScale;
  /** Letter-grade boundaries (e.g. A ≥ 80). Empty = no letter grades. */
  gradeBands?: GradeBand[];
  /** Scheduled result release: students can't see scores until this time (ISO).
   *  When unset, falls back to `availableUntil` (see resultsHeldUntil in server/index.ts)
   *  so results are held until the Scheduler window closes by default. */
  resultsReleaseAt?: string | null;
  /** Hide candidate identity from graders while marking (revealed once released). */
  anonymousGrading?: boolean;
  // ── Sections (optional grouping of questions) ──
  sections?: ExamSection[];
  /** Blueprint: auto-assemble each attempt by drawing N questions per topic tag.
   *  When set (non-empty), it overrides plain question-pool drawing. */
  blueprint?: { tag: string; count: number }[];
  createdAt: string;
}

export interface ExamSection {
  id: string;
  title: string;
  instructions?: string;
  /** Question pool: serve this many randomly-drawn questions from the section per attempt (0/undefined = serve all). */
  drawCount?: number;
  /** Suggested time budget for this section, in minutes (shown to candidates; advisory). */
  timeLimitMinutes?: number;
}

export type RegistrationStatus =
  | "registered"
  | "checked_in"
  | "in_progress"
  | "submitted";

/** Admin confirmation state — a candidate may only sit an exam when "confirmed". */
export type ApprovalStatus = "pending" | "confirmed" | "rejected";

export interface Registration {
  id: string;
  tenantId?: string;
  examId: string;
  candidateId: string;
  status: RegistrationStatus;
  approval: ApprovalStatus;
  scheduledStart: string | null;
  systemCheckPassed: boolean;
  studentRef?: string | null;     // student ID / registration number captured at check-in
  rulesAcceptedAt?: string | null; // when the candidate accepted the rules + policies
  verificationPhoto?: string | null; // webcam photo captured at check-in (data URL)
  idDocumentPhoto?: string | null;  // photo of the candidate's ID document, captured/uploaded at check-in (data URL)
  idVerified?: boolean;             // a proctor confirmed the ID matches the candidate
  idVerifiedBy?: string | null;     // name of the staff member who verified the ID
  idVerifiedAt?: string | null;     // when the ID was verified
  roomScanPhotos?: string[];        // short webcam room-scan frames captured at check-in (data URLs)
  checkedInAt?: string | null;    // when the candidate completed system check-in (attendance)
  createdAt?: string;             // when the registration was created
  remindersSent?: string[];       // which scheduled reminders have already gone out ("24h","1h")
  /** Set when the candidate failed to start within the grace window after the scheduled start. */
  flaggedLate?: boolean;
  /** Human-readable late note, e.g. "was 30 min late". */
  lateReason?: string | null;
}

export type AttemptStatus = "in_progress" | "submitted";

/**
 * Where an attempt sits in the grading lifecycle:
 *  - "auto_graded": every question was machine-gradeable; score is final and visible.
 *  - "pending_review": one or more short answers need a human grade; score is
 *      provisional and hidden from the candidate; no certificate yet.
 *  - "released": a grader finished manual marking and published the result.
 */
export type GradingStatus = "auto_graded" | "pending_review" | "released";

export interface Attempt {
  id: string;
  tenantId?: string;
  registrationId: string;
  examId: string;
  candidateId: string;
  startedAt: string;
  submittedAt: string | null;
  durationMinutes: number;
  score: number | null; // percentage (provisional while pending_review); curved if the exam has a grade scale
  /** Raw (uncurved) percentage, kept for transparency when a grade scale is applied. */
  rawScore?: number | null;
  passed: boolean | null;
  status: AttemptStatus;
  gradingStatus?: GradingStatus;
  releasedAt?: string | null;
  /** Independent second-marker score, recorded for reconciliation/double-blind grading. */
  secondMark?: { graderId: string; graderName: string; score: number; at: string } | null;
  // ── Live proctor intervention ──
  /** Whether a proctor has paused this attempt (timer frozen, candidate locked out). */
  paused?: boolean;
  /** When the current pause began (ISO); null when not paused. */
  pausedAt?: string | null;
  /** Accumulated paused time (ms), added to the deadline so paused time isn't lost. */
  pausedMs?: number;
  /** Why the attempt is paused: a proctor-granted rest "break" (an accommodation) or an ordinary proctor pause. */
  pauseReason?: "break" | "proctor" | null;
  /** After any pause ends, integrity flags are ignored until this time (ISO), so a student coming back from
   *  a break is not penalised for the moment it takes to settle back in (return to full screen, face the camera). */
  eventGraceUntil?: string | null;
  /** Set when a proctor force-submitted the attempt. */
  terminated?: boolean;
  terminationReason?: string | null;
  /** Messages a proctor has sent to the candidate during the attempt. */
  proctorMessages?: { id: string; text: string; at: string }[];
  // ── Geofence continuous monitoring (Phase 2) ──
  /** ISO timestamp of the first continuous check that found the candidate outside every
   *  approved area since their last return; null while inside (or not yet checked). */
  geofenceOutsideSince?: string | null;
  /** Set when the exam's exit policy escalated to "lock" — blocks the exam UI (the timer
   *  keeps running, unlike `paused`) until the candidate returns inside an approved area. */
  geofenceLocked?: boolean;
  /** True when the current pause was auto-triggered by the geofence exit policy (auto-resumes
   *  once the candidate returns), as opposed to a manual proctor pause. */
  geofencePauseAuto?: boolean;
  // ── Per-attempt question delivery (frozen at start so resume is stable) ──
  /** The exact question ids served to this attempt, in served order. */
  questionIds?: string[];
  /** Per-question option order as served (option strings). */
  optionOrders?: Record<string, string[]>;
  /** Parameterized — frozen random variable values per question: questionId → { varName → value }. */
  paramValues?: Record<string, Record<string, number>>;
}

export interface Answer {
  id: string;
  attemptId: string;
  questionId: string;
  value: string;
  correct: boolean | null;
  /** Points actually awarded (supports partial credit + manual grading). */
  awardedPoints?: number | null;
  /** Set when a short answer didn't auto-match and awaits a human grade. */
  needsReview?: boolean;
  /** How the points were assigned. */
  gradedBy?: "auto" | "manual" | null;
  /** Optional grader note, shown to the candidate once results are released. */
  feedback?: string | null;
  /** Per-criterion points for rubric-graded answers (criterionId → points). */
  rubricScores?: Record<string, number>;
  /** When the student set this answer, on their own device (ms). Used so an older copy that arrives late can't overwrite a
   *  newer one (see server/answerOrder.ts). */
  clientSavedAt?: number;
  /** True when this answer reached the server only after the exam had closed (a connection drop held it back on the student's
   *  computer). It was written before the deadline, but the teacher can see it arrived late. */
  recoveredLate?: boolean;
  /** When the server received a recovered answer (ISO). */
  receivedAt?: string;
}

/** The complete set of proctoring event types the client may report. Used both as
 *  the source of the `ProctorEventType` union and as a runtime allowlist when
 *  validating candidate-submitted events on the server. */
export const PROCTOR_EVENT_TYPES = [
  "face_missing",
  "multiple_faces",
  "tab_blur",
  "fullscreen_exit",
  "system_check",
  "copy_attempt",
  "paste_attempt",
  "screenshot_attempt",
  "screen_capture",
  "incognito",
  "shortcut_blocked",
  "audio_noise",
  "multi_monitor",
  "geofence_exit",
  "calculator_open",
  "calculator_close",
  "calculator_minimize",
  "wake_lock_unsupported",
  "device_resumed",
  "media_play",
  "media_pause",
  "media_replay",
  "media_completed",
] as const;

export type ProctorEventType = (typeof PROCTOR_EVENT_TYPES)[number];

export type Severity = "info" | "warning" | "high";

/** A single GPS check recorded during geofence verification (entry check, and later
 *  continuous checkpoints). Kept even for successful/benign checks, so the full
 *  location history can be exported as an audit report. */
export type GeofenceLogEventType = "ENTRY" | "GPS_DISABLED" | "GPS_PERMISSION_DENIED" | "LOW_ACCURACY" | "DENIED" | "EXIT";

export interface GeofenceLog {
  id: string;
  registrationId: string;
  /** Set once an attempt exists (continuous-monitoring checkpoints); null for pre-attempt entry checks. */
  attemptId: string | null;
  examId: string;
  candidateId: string;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  distanceMeters: number | null;
  nearestCenterLabel: string | null;
  insideGeofence: boolean;
  eventType: GeofenceLogEventType;
  ipAddress: string | null;
  deviceId: string | null;
  browser: string | null;
  operatingSystem: string | null;
  at: string;
}

export interface ProctorEvent {
  id: string;
  attemptId: string;
  type: ProctorEventType;
  /** Fullscreen exit saved while the attempt was still open, before any finalization. */
  recordedDuringAttempt?: boolean;
  severity: Severity;
  message: string;
  at: string;
}

/** A webcam frame captured during a proctored attempt. A rolling series is kept per attempt. */
export interface Snapshot {
  id: string;
  attemptId: string;
  dataUrl: string; // small JPEG data URL
  at: string;
}

export interface Certificate {
  id: string;
  tenantId?: string;
  certNumber: string;
  attemptId: string;
  candidateId: string;
  examId: string;
  score: number;
  issuedAt: string;
}

/** A message recorded by the mailer — viewable in the admin outbox. */
export interface EmailMessage {
  id: string;
  /** Which school this send belongs to — populated by call sites that have a
   *  tenant context (most do); omitted only for platform-level mail with no
   *  single owning tenant. */
  tenantId?: string;
  to: string;
  subject: string;
  body: string;
  sentAt: string;
  /** Outcome: "logged" (mock), "sent" (delivered by a real transport), or "failed". */
  delivery?: "logged" | "sent" | "failed";
  error?: string | null;
  provider?: string; // "mock" | "smtp" | "ethereal"
}

export type AnnouncementAudience = "everyone" | "students" | "instructors" | "admins";
export type AnnouncementPriority = "normal" | "high" | "urgent";
export type AnnouncementChannel = "in_app" | "email" | "sms" | "whatsapp";
export type AnnouncementStatus = "draft" | "scheduled" | "sent";

/** An institution-wide announcement, optionally scheduled and delivered over channels. */
export interface Announcement {
  id: string;
  tenantId?: string;
  title: string;
  message: string;
  audience: AnnouncementAudience;
  priority: AnnouncementPriority;
  channels: AnnouncementChannel[];
  status: AnnouncementStatus;
  scheduledFor?: string | null;
  createdAt: string;
  sentAt?: string | null;
  emailedCount?: number; // recipients actually emailed (when the email channel is on)
  createdBy?: string;
  /** Pinned announcements float to the top of the recipient's feed. */
  pinned?: boolean;
  /** Free-text sender department/office (e.g. "IT Services", "Registrar") — displayed as a tag, not tied to the Faculty/Department org entities. */
  department?: string;
}

/** Per-student read receipt for an announcement — drives unread badges/dots
 *  and the "mark as read" affordance. Only candidates read via this feed
 *  today, so this is candidate-scoped. */
export interface AnnouncementRead {
  id: string;
  tenantId?: string;
  announcementId: string;
  candidateId: string;
  readAt: string;
}

/** One tenant's settings (a single record per tenant, id === that tenant's
 *  id — no longer the literal constant "org"; see server/tenant.ts's
 *  getOrgSettings()). Some fields drive real behavior. */
export interface OrgSettings {
  id: string;
  name: string;
  supportEmail: string;
  website: string;
  timezone: string;
  defaultPassingScore: number;   // default for new exams
  defaultProctored: boolean;     // default for new exams
  autoConfirmEnrollment: boolean; // open-exam auto-enrollments are confirmed immediately
  type?: string;                 // University, College, …
  accreditation?: string;
  phone?: string;
  address?: string;
  plan?: string;                 // display-only subscription tier
  /** Hex accent color for this school's own Admin console — overrides the
   *  platform default (PlatformBranding.defaultBrandColor) when set. Unset
   *  means "use whatever the platform default currently is", not "use
   *  today's default forever" — a later platform-default change still
   *  applies to every tenant that never picked their own color. */
  brandColor?: string | null;
  /** Reusable named rubrics a grader can save once and apply to essay/code questions. */
  rubricLibrary?: { id: string; name: string; criteria: RubricCriterion[] }[];
  /** Cadence for the admin summary email digest. */
  digestFrequency?: "off" | "daily" | "weekly";
  /** Auto-purge audit logs older than this many days (0/undefined = keep forever). */
  auditRetentionDays?: number;
  /** Ascending score-band break points for the Analytics "Score Distribution"
   *  chart — e.g. [20,40,60,80] renders 0–20/21–40/41–60/61–80/81–100 (the
   *  final 100% ceiling is always implicit, never stored). Defaults to that
   *  same 5-band scheme when unset. */
  scoreBandEdges?: number[];
  /** When the last digest was emailed (ISO) — drives the scheduler. */
  digestLastSentAt?: string | null;
  /** Also send exam reminders by SMS/WhatsApp (requires an SMS provider configured server-side). */
  smsReminders?: boolean;
  /** Outbound webhooks — POST a signed JSON payload to each URL when subscribed events fire. */
  webhooks?: Webhook[];
  /** Public read-only API keys (only a hash is stored; the secret is shown once on creation). */
  apiKeys?: ApiKeyRecord[];
  /** Scheduled report exports emailed on a cadence. */
  scheduledReports?: ScheduledReport[];
  /** How this institution organizes learning — see LearningStructureConfig.
   *  Always present after initDb's backfill; optional in the type only
   *  because older in-memory records predate this field. */
  learningStructure?: LearningStructureConfig;
  /** Recipients for Status & Reliability Center incident alerts. */
  reliabilityAlertEmails?: string[];
  reliabilityAlertSmsNumbers?: string[];
  /** Off by default — a "degraded" reading only opens an incident (and notifies)
   *  when true; "down" always notifies regardless of this setting. */
  reliabilityNotifyOnDegraded?: boolean;
  /** Org-wide module toggle — when off, `media_comprehension` is hidden from the Exam Builder's
   *  type picker (already-authored questions of this type keep working). Opt-in, off by default. */
  mediaAssessmentEnabled?: boolean;
  // ── SSO auto-provisioning ──
  /** When enabled, Microsoft SSO creates a new candidate account if no matching email exists.
   *  Off by default — existing behaviour requires a pre-created account. */
  ssoAutoProvision?: boolean;
  /** When set, only emails from these domains are auto-provisioned (e.g. ["university.edu"]).
   *  Empty/unset = any domain Microsoft verifies is allowed. */
  ssoAllowedDomains?: string[];
  /** When enabled, SSO auto-provisioning only works for emails in ssoRoster.
   *  Upload a CSV of allowed student emails to restrict who can create accounts. */
  ssoRosterEnabled?: boolean;
  /** List of allowed students for SSO auto-provisioning with profile data. */
  ssoRoster?: SsoRosterEntry[];
}

/** A pre-registered student in the SSO roster. Profile fields are auto-filled on first SSO sign-in. */
export interface SsoRosterEntry {
  email: string;
  studentId?: string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  gender?: string;
  studentClass?: string;
}

// ---- Learning structure (foundational config layer — see the "Learning
// structure abstraction" project note) ----
export const LEARNING_STRUCTURE_MODES = ["academic", "cohort", "hybrid"] as const;
export type LearningStructureMode = (typeof LEARNING_STRUCTURE_MODES)[number];

/** Drives which structural concepts (academic years/semesters/levels vs.
 *  cohorts) are active for this institution, and what to call them in the UI.
 *  This is the foundational config layer for Oriole's main driving
 *  architecture goal: every module that touches terms/levels/cohorts should
 *  read this instead of hardcoding one structure. Not yet consumed by any
 *  existing module — those are migrated to it incrementally, module by
 *  module, rather than all at once. */
export interface LearningStructureConfig {
  mode: LearningStructureMode;
  useAcademicYears: boolean;
  useSemesters: boolean;
  useLevels: boolean;
  useCohorts: boolean;
  /** UI terminology overrides, since institutions name these differently
   *  (a university says "Semester", a bootcamp might say "Sprint"). */
  academicYearLabel: string;
  semesterLabel: string;
  levelLabel: string;
  cohortLabel: string;
}

export const DEFAULT_LEARNING_STRUCTURE: LearningStructureConfig = {
  mode: "academic",
  useAcademicYears: true, useSemesters: true, useLevels: true, useCohorts: true,
  academicYearLabel: "Academic Year", semesterLabel: "Semester", levelLabel: "Level", cohortLabel: "Class",
};

/** An outbound webhook subscription. */
export interface Webhook {
  id: string;
  url: string;
  events: string[];          // e.g. ["attempt.submitted", "result.released", "certificate.issued"]
  secret: string;            // used to sign payloads (HMAC-SHA256, header x-orcalis-signature)
  active: boolean;
  createdAt: string;
  lastStatus?: number | null; // HTTP status of the most recent delivery
  lastAt?: string | null;
}

/** A public API key. Only `keyHash` is persisted; the raw key is returned once at creation. */
export interface ApiKeyRecord {
  id: string;
  name: string;
  prefix: string;            // first chars, shown for identification (e.g. "ok_live_a1b2")
  keyHash: string;           // sha256 of the full key
  createdAt: string;
  lastUsedAt?: string | null;
}

/** A scheduled report export emailed to recipients on a cadence. */
export interface ScheduledReport {
  id: string;
  reportKey: "results" | "students" | "certificates";
  frequency: "daily" | "weekly";
  recipients: string[];
  lastSentAt?: string | null;
}

/** The canonical set of webhook event names. */
export const WEBHOOK_EVENTS = ["attempt.submitted", "result.released", "certificate.issued", "exam.published", "incident.opened", "incident.resolved"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

// ---- Status & Reliability Center ----
// Oriole runs as a single Express process (no separate microservices, no job
// queue, no clustering) — these are honest, independently-measurable
// subsystems within that one process, not literal separate services. `api` is
// the overall request layer and is diagnostic-only (dashboard/public display),
// deliberately excluded from the reliability-score's uptime component so a
// global signal that's already the union of the other six isn't double-counted.
export const RELIABILITY_SUBSYSTEMS = ["api", "database", "examDelivery", "auth", "notifications", "fileStorage", "backgroundJobs"] as const;
export type ReliabilitySubsystemKey = (typeof RELIABILITY_SUBSYSTEMS)[number];

export type ReliabilityStatus = "operational" | "degraded" | "down";

/** One health-check tick's measurement for one subsystem. Raw samples are
 *  retained briefly (see server/reliability.ts) then rolled up and purged —
 *  every field here must be a real measurement, never a placeholder. */
export interface ReliabilitySample {
  id: string;
  subsystem: ReliabilitySubsystemKey;
  at: string;
  status: ReliabilityStatus;
  requestCount: number;
  errorCount: number;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  p95LatencyMs: number | null;
  p99LatencyMs: number | null;
  /** Subsystem-specific detail, e.g. {dbRoundTripMs}, {rssMb, loadavg1}, {mailerError}, {jobName, jobDurationMs}. */
  meta?: Record<string, unknown> | null;
}

/** One UTC day's aggregate for one subsystem — kept indefinitely (small: ~7
 *  rows/day), unlike raw samples. Backs the 7d/30d/90d/365d timeline views. */
export interface ReliabilityDailyRollup {
  id: string; // `${subsystem}:${date}`
  subsystem: ReliabilitySubsystemKey;
  date: string; // UTC YYYY-MM-DD
  sampleCount: number;
  upSamples: number;
  degradedSamples: number;
  downSamples: number;
  uptimePct: number;
  avgLatencyMs: number | null;
  minLatencyMs: number | null;
  maxLatencyMs: number | null;
  p95LatencyMs: number | null;
  p99LatencyMs: number | null;
  requestCount: number;
  errorCount: number;
}

/** Computed, real impact of an incident on exam-taking — Oriole's differentiator.
 *  Every count here is derived from actual Attempt rows; `examIntegrityVerdict`
 *  is never asserted without `examIntegrityBasis` naming the specific evidence. */
export interface ExamImpactAnalysis {
  windowStart: string;
  windowEnd: string;
  affectedExamIds: string[];
  attemptsOverlapping: number;
  attemptsInterrupted: number;
  attemptsAutoRecovered: number;
  attemptsRequiringManualRecovery: number;
  attemptsLost: number;
  studentsAffected: number;
  examIntegrityVerdict: "maintained" | "review_recommended";
  examIntegrityBasis: string;
}

export interface ReliabilityIncidentEvent {
  id: string;
  at: string;
  type: "opened" | "identified" | "notified" | "monitoring" | "auto_resolved" | "manually_resolved" | "note";
  message: string;
}

export interface ReliabilityIncident {
  id: string;
  subsystem: ReliabilitySubsystemKey;
  severity: "minor" | "major" | "critical";
  status: "investigating" | "identified" | "monitoring" | "resolved";
  title: string;
  openedAt: string;
  resolvedAt: string | null;
  autoResolved: boolean;
  timeline: ReliabilityIncidentEvent[];
  impact: ExamImpactAnalysis | null;
}

/** A class/section of students (Teams-style). Exams are assigned to the whole class at a
 *  scheduled time. Distinct from a Learning Structure "Cohort" (a top-level intake/batch,
 *  e.g. "2025/2026") — a Cohort *contains* classes via `academicYearId`, it isn't one. */
export interface ClassGroup {
  id: string;
  tenantId?: string;
  name: string;
  code?: string;
  description?: string;
  memberIds: string[];
  assignments: { examId: string; scheduledStart: string | null; assignedAt: string }[];
  createdAt: string;
  /** The Cohort/Academic Year this class belongs to (same `AcademicYear` entity, just
   *  relabeled "Cohort" when `learningStructure.mode === "cohort"`). Optional — not every
   *  institution organizes classes by intake year. */
  academicYearId?: string | null;
}

// ---- Digital library (Digital Learning Resource Management) ----
export const BOOK_GENRES = ["Novel", "Fiction", "Science fiction", "Fantasy", "Historical fiction", "Mystery", "Thriller", "Horror"] as const;
export type BookGenre = (typeof BOOK_GENRES)[number];

/** What kind of academic resource this is. "eBook" covers the original
 *  recreational-reading use case (genre applies only to this type). */
export const RESOURCE_TYPES = [
  "Textbook", "Lecture Notes", "Past Questions", "Video", "Audio", "Assignment Guide", "Lab Manual",
  "Research Paper", "Journal", "Presentation", "Source Code", "ZIP Resources", "External Link", "eBook",
  "Policy Document", "Course Outline", "Other",
] as const;
export type ResourceType = (typeof RESOURCE_TYPES)[number];

export const RESOURCE_DIFFICULTIES = ["Beginner", "Intermediate", "Advanced"] as const;
export type ResourceDifficulty = (typeof RESOURCE_DIFFICULTIES)[number];

/** Who can see a resource. "institution" = every student; "scoped" = only
 *  students in `classIds` (via ClassGroup.memberIds) or listed directly in
 *  `studentIds` — the only real enrollment primitive this app has. Faculty/
 *  department/programme/course/level are descriptive metadata on the resource
 *  itself (for search & browsing), not access-control gates, since User has
 *  no faculty/department/programme fields to check against. */
export interface ResourceVisibility {
  scope: "institution" | "scoped";
  classIds: string[];
  studentIds: string[];
}

/** A learning resource (book, lecture notes, past questions, video link, etc.)
 *  an admin/facilitator has added to the library. `coverImage` follows the
 *  same convention as Exam.coverImage (a validated data: URL, no separate
 *  file storage). `fileData` is the uploaded document itself (also a data:
 *  URL, same no-separate-storage convention, just a higher size cap) — when
 *  it's a PDF, totalPages is auto-detected from it server-side. `externalUrl`
 *  is an optional link instead of/alongside an upload (the recommended way to
 *  reference full lecture-length video, since direct upload is capped by the
 *  data-URL storage model). There is no in-app reader/viewer — "Read" opens
 *  fileData or externalUrl in a new tab. `checksum` (SHA-256 of fileData) is
 *  used for duplicate-upload detection. Faculty/department/programme names are
 *  denormalized from the org entities at save time so students never need a
 *  join. `version` increments on every file replacement; prior versions are
 *  kept in the resourceVersions table. */
export interface Book {
  id: string;
  tenantId?: string;
  title: string;
  author: string;
  genre: BookGenre;
  resourceType: ResourceType;
  coverImage?: string | null;
  fileData?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
  fileSize?: number | null;
  checksum?: string | null;
  externalUrl?: string | null;
  totalPages: number;
  pagesAutoDetected?: boolean;
  description?: string;
  summary?: string;
  tags?: string[];
  academicYearId?: string | null;
  academicYearName?: string | null;
  semester?: string;
  facultyId?: string | null;
  facultyName?: string | null;
  departmentId?: string | null;
  departmentName?: string | null;
  programId?: string | null;
  programName?: string | null;
  course?: string;
  courseCode?: string;
  level?: string;
  instructor?: string;
  publisher?: string;
  edition?: string;
  isbn?: string;
  language?: string;
  difficulty?: ResourceDifficulty | null;
  estimatedReadingTime?: number | null;
  visibility: ResourceVisibility;
  status: "draft" | "published";
  availableFrom?: string | null;
  availableUntil?: string | null;
  canDownload: boolean;
  canPreview: boolean;
  downloadLimit?: number | null;
  watermarkPdf?: boolean;
  version: number;
  viewCount: number;
  downloadCount: number;
  uploadedBy: string;
  createdAt: string;
  updatedAt?: string;
}

/** A prior file snapshot of a Book, kept whenever the file is replaced so
 *  admins can view history / restore, while students always see the latest. */
export interface ResourceVersion {
  id: string;
  tenantId?: string;
  bookId: string;
  version: number;
  fileData?: string | null;
  fileName?: string | null;
  fileMime?: string | null;
  fileSize?: number | null;
  checksum?: string | null;
  changeLog?: string;
  uploadedBy: string;
  createdAt: string;
}

export interface ResourceBookmark {
  id: string;
  tenantId?: string;
  bookId: string;
  candidateId: string;
  createdAt: string;
}

export interface ResourceRating {
  id: string;
  tenantId?: string;
  bookId: string;
  candidateId: string;
  score: number; // 1-5
  comment?: string;
  createdAt: string;
}

/** One row per successful download, used only to enforce per-student
 *  downloadLimit — not a full audit entry (too high-volume for the
 *  tamper-evident audit_logs chain). */
export interface ResourceDownloadLog {
  id: string;
  tenantId?: string;
  bookId: string;
  candidateId: string;
  at: string;
}

/** One student's reading position in one book. currentPage/percentage are
 *  set by the student directly (there's no reader to auto-track pages). */
export interface ReadingProgress {
  id: string;
  tenantId?: string;
  bookId: string;
  candidateId: string;
  currentPage: number;
  updatedAt: string;
}

// ---- Institution structure ----
export interface Faculty { id: string; tenantId?: string; name: string; createdAt: string; }
export interface Department { id: string; tenantId?: string; name: string; facultyId?: string | null; createdAt: string; }
export interface Program { id: string; tenantId?: string; name: string; departmentId?: string | null; level?: string; createdAt: string; }
export interface Campus { id: string; tenantId?: string; name: string; location?: string; createdAt: string; }
export interface AcademicYear { id: string; tenantId?: string; name: string; startDate?: string | null; endDate?: string | null; current?: boolean; createdAt: string; }

/** Per-subject performance trend for one student. */
export interface SubjectTrend {
  subject: string;
  attempts: number;
  avg: number;
  best: number;
  first: number;
  last: number;
  slope: number;            // least-squares points-per-exam; 0 when a single sitting
  trend: "improving" | "steady" | "declining" | "single";
  scores: number[];         // chronological scores, for the sparkline
}
/** A student's cross-subject trend infographic data. */
export interface StudentTrend {
  points: { score: number; at: string | null; subject: string; examTitle: string }[];
  overall: { trend: "up" | "flat" | "down"; delta: number }; // delta = 2nd-half avg minus 1st-half avg
  subjects: SubjectTrend[];
  summary: string;
}

export type RegradeStatus = "open" | "resolved" | "rejected";
/** A student's request to have a released result reviewed, routed to a grader. */
export interface RegradeRequest {
  id: string;
  tenantId?: string;
  attemptId: string;
  candidateId: string;
  examId: string;
  reason: string;
  status: RegradeStatus;
  response?: string | null;     // grader's written outcome
  scoreBefore?: number | null;
  scoreAfter?: number | null;   // set if the grade was adjusted
  createdAt: string;
  resolvedAt?: string | null;
  resolvedBy?: string | null;   // grader name
}

/** A recorded administrative action for the audit trail. */
export interface AuditLog {
  id: string;
  at: string;
  /** Which school this entry belongs to — populated whenever the actor has a
   *  tenant (i.e. every tenant-admin action); absent only for a handful of
   *  pre-session/system events with no single owning tenant. Never part of
   *  the tamper-evidence hash (see auditEntryHash in server/db.ts), so it can
   *  be filtered on without touching the existing hash chain. */
  tenantId?: string;
  actorId: string;
  actorName: string;
  action: string; // dot-namespaced, e.g. "exam.published"
  target: string; // human-readable description
  /** Set when this action happened during a Super Admin "log in as" session —
   *  the impersonating Super Admin's display name. Never part of the hash
   *  (same as tenantId above), so it's pure metadata, not tamper-evidence. */
  viaImpersonation?: string;
  /** Tamper-evidence: sha256(prevHash + canonical(entry)), hash-chained to the prior entry. */
  hash?: string;
  prevHash?: string;
}

// ---- API response shapes ----

export interface SafeUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  avatarUrl?: string;
  gender?: string;
  phone?: string;
  studentClass?: string;
  notificationPrefs?: NotificationPrefs;
  twoFactorEnabled?: boolean;
  customRoleId?: string | null;
  /** Resolved permission keys (own role + inherited), for staff users only. */
  permissions?: string[];
  mustChangePassword?: boolean;
  /** Set only when this session is a Super Admin "log in as" session — drives
   *  the impersonation banner and the "End impersonation" action. */
  impersonatedBy?: { superAdminId: string; superAdminName: string } | null;
}

/** A question delivered to the candidate — never includes the correct answer. */
export interface PublicQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  options?: string[];
  points: number;
  sectionId?: string | null;
  // ── code questions ──
  codeLanguage?: string;
  starterCode?: string;
  /** Sample test cases the candidate can run against (visible by design). */
  testCases?: { input: string; expected: string }[];
  // ── matching / ordering / cloze / hotspot ──
  /** Matching — left-hand prompts. Answer = JSON array of chosen rights aligned to these. */
  matchPrompts?: string[];
  /** Cloze — number of blanks. Answer = JSON array of strings, one per blank. */
  blankCount?: number;
  /** Hotspot — image the candidate clicks. Answer = JSON {x,y} in % (0..100). */
  imageUrl?: string;
  /** Parameterized — the random variable values shown to this candidate (already substituted into prompt). */
  paramValues?: Record<string, number>;
  // ── media_comprehension ──
  mediaKind?: "audio" | "video" | "image" | "pdf" | "passage";
  /** Where to fetch the stimulus from — the authenticated per-attempt media endpoint, never a raw/public URL. */
  mediaUrls?: string[];
  mediaExternalUrl?: string;
  mediaConfig?: Question["mediaConfig"];
  answerFormat?: Question["answerFormat"];
  /** Set only on the passage "owner" question. */
  passageText?: string;
  passageGroupId?: string;
}

export interface ExamListItem {
  registration: Registration;
  exam: Exam;
  attempt: Attempt | null;
  /** Question count for this exam — only populated by list endpoints that compute it cheaply (e.g. GET /api/exams). */
  questionCount?: number;
}
