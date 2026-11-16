import { type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  LayoutDashboard, BarChart3, HeartPulse, Activity, Building2, ClipboardList, PauseCircle, Archive,
  CreditCard, KeyRound, Key, Gauge, ShieldCheck, Users, ScrollText, Radio, UserCheck, BookOpen, Monitor,
  CalendarClock, History, Database, HardDrive, Zap, Mail, FileSearch, LogIn, ShieldAlert, Palette, Settings,
  Flag, FileText, Bell, LifeBuoy, MessageSquare, MessageCircle, DollarSign, TrendingUp, PieChart, Download,
  Code2, Braces, Info, UserCircle, Lock,
} from "lucide-react";
import { useSuperAdminAuth } from "@/lib/superAdminAuth";
import { useT } from "@/lib/i18n";
import { AppNav } from "@/components/nav/AppNav";
import type { NavSection } from "@/lib/nav";

// Clones AdminShell.tsx's structural pattern (collapsible groups, mobile
// drawer, brand mark) but is otherwise unconnected to it — separate
// localStorage keys below so collapse/expand state never collides if an
// operator has both consoles open, and no `can()`/Cap gating since Super
// Admin has no permission tiers in v1 (every account is equally privileged).
//
// Renders the FULL ~15-section shape from the v2.0.0 spec so the overall
// platform IA is visible now, but only "Dashboard" is a real route this
// workstream — every other item has no `to` and renders disabled (grayed,
// non-navigating, "Soon" badge). Deliberately NOT stub pages: a disabled list
// item can't 404 or go stale the way an abandoned placeholder route can. Only
// add a real `to` here in the same batch that builds that section for real.
type NavItem = { labelKey: string; icon: typeof BookOpen; to?: string; external?: boolean };
type NavGroup = { key: string; labelKey: string; items: NavItem[] };

const TOP_ITEM: NavItem = { to: "/super-admin/dashboard", labelKey: "sanav.dashboard", icon: LayoutDashboard };

const GROUPS: NavGroup[] = [
  { key: "platform", labelKey: "sanav.secPlatform", items: [
    { labelKey: "sanav.platformAnalytics", icon: BarChart3, to: "/super-admin/analytics" },
    // Deliberately NOT built as its own page — see the CHANGELOG's own note
    // on this decision: a Super Admin System Health page would ~100%
    // duplicate the tenant-side /admin/system-health and the public status
    // page (same reliability engine, just behind a different login). Left
    // disabled rather than reversing that call.
    { labelKey: "sanav.systemHealth", icon: HeartPulse },
    // The public status page needs no tenant session, so it's a real link
    // out (new tab) rather than a rebuilt duplicate.
    { labelKey: "sanav.statusOverview", icon: Activity, to: "/status", external: true },
  ] },
  { key: "tenants", labelKey: "sanav.secTenants", items: [
    { labelKey: "sanav.institutions", icon: Building2, to: "/super-admin/institutions" },
    // Real now: the public "Request Access" form (src/pages/RequestAccess.tsx)
    // feeds a queue an Owner reviews here — approve creates the tenant via the
    // same path as "Create Organization", or reject with a reason.
    { labelKey: "sanav.tenantRequests", icon: ClipboardList, to: "/super-admin/tenant-requests" },
    // Suspend/reactivate is a real action already on Institutions — same page.
    { labelKey: "sanav.tenantSuspension", icon: PauseCircle, to: "/super-admin/institutions" },
    // Export + cascading delete (the real "archive/offboard" flow) also live
    // on Institutions — same page, not a separate build.
    { labelKey: "sanav.tenantArchive", icon: Archive, to: "/super-admin/institutions" },
  ] },
  { key: "licensing", labelKey: "sanav.secLicensing", items: [
    { labelKey: "sanav.subscriptionPlans", icon: CreditCard, to: "/super-admin/plans" },
    { labelKey: "sanav.activeLicenses", icon: KeyRound, to: "/super-admin/licenses" },
    { labelKey: "sanav.licenseKeys", icon: Key, to: "/super-admin/license-keys" },
    // Usage Limits isn't a separate page — it's exactly what Active Licenses
    // already shows (usage vs. each tenant's plan limits), so both nav items
    // deliberately point at the same real page rather than building a
    // duplicate. Matches this shell's own "no stub pages" rule.
    { labelKey: "sanav.usageLimits", icon: Gauge, to: "/super-admin/licenses" },
  ] },
  { key: "users", labelKey: "sanav.secUsers", items: [
    { labelKey: "sanav.superAdmins", icon: ShieldCheck, to: "/super-admin/team" },
    // Real now: Owner/Support tiers on the same Team page (an Owner-only
    // toggle per member) — same page as Super Admins, not a separate list,
    // since it's the same accounts with the same table, just a tier on each.
    { labelKey: "sanav.platformSupportStaff", icon: Users, to: "/super-admin/team" },
    // Security Center already IS the platform activity/audit log — same page.
    { labelKey: "sanav.activityLogs", icon: ScrollText, to: "/super-admin/security" },
  ] },
  { key: "monitoring", labelKey: "sanav.secMonitoring", items: [
    // All 4 are facets of one real fact — who's mid-exam right now — so all
    // 4 point at the one real page rather than 4 near-identical builds.
    { labelKey: "sanav.livePlatform", icon: Radio, to: "/super-admin/monitoring" },
    { labelKey: "sanav.activeUsers", icon: UserCheck, to: "/super-admin/monitoring" },
    { labelKey: "sanav.activeExams", icon: BookOpen, to: "/super-admin/monitoring" },
    { labelKey: "sanav.activeSessions", icon: Monitor, to: "/super-admin/monitoring" },
  ] },
  { key: "maintenance", labelKey: "sanav.secMaintenance", items: [
    { labelKey: "sanav.maintenanceMode", icon: CalendarClock, to: "/super-admin/maintenance" },
    // Both now real sections ON that same page (History = a filtered slice
    // of the audit trail; Queue = the new scheduled-windows feature) rather
    // than separate pages for what's really one workflow.
    { labelKey: "sanav.maintenanceHistory", icon: History, to: "/super-admin/maintenance" },
    { labelKey: "sanav.maintenanceQueue", icon: ClipboardList, to: "/super-admin/maintenance" },
  ] },
  // Real now: Infrastructure surfaces actual table row counts, library
  // resource storage, real email delivery stats, and the real scheduled-job
  // run history — all things this app already tracks, just never surfaced
  // together. Cache stays disabled: there genuinely is no cache layer
  // anywhere in this app, so a "Cache" page would have nothing real to show.
  { key: "infrastructure", labelKey: "sanav.secInfrastructure", items: [
    { labelKey: "sanav.database", icon: Database, to: "/super-admin/infrastructure" },
    { labelKey: "sanav.storage", icon: HardDrive, to: "/super-admin/infrastructure" },
    { labelKey: "sanav.cache", icon: Zap },
    { labelKey: "sanav.queues", icon: ClipboardList, to: "/super-admin/infrastructure" },
    { labelKey: "sanav.emailServices", icon: Mail, to: "/super-admin/infrastructure" },
  ] },
  { key: "security", labelKey: "sanav.secSecurity", items: [
    { labelKey: "sanav.securityCenter", icon: FileSearch, to: "/super-admin/security" },
    // Both of these are already IN Security Center's own audit trail
    // (login/login_failed events, security-relevant actions) — same page,
    // not a second view of the same data.
    { labelKey: "sanav.loginLogs", icon: LogIn, to: "/super-admin/security" },
    { labelKey: "sanav.securityEvents", icon: ShieldAlert, to: "/super-admin/security" },
    // A Super Admin API key system was fully built once and then reverted —
    // see CHANGELOG.md "Not shipped — API Keys (duplicate of an existing
    // feature)". The tenant-side system (AdminIntegrations.tsx) already
    // covers this; a second, parallel key system would be exactly the
    // confusing duplicate that entry describes. Left disabled on purpose.
    { labelKey: "sanav.apiKeys", icon: Lock },
  ] },
  { key: "configuration", labelKey: "sanav.secConfiguration", items: [
    { labelKey: "sanav.brandingDefaults", icon: Palette, to: "/super-admin/branding" },
    { labelKey: "sanav.platformSettings", icon: Settings, to: "/super-admin/settings" },
    // No backing infrastructure or concrete flag exists yet — deliberately
    // left disabled rather than shipping placeholder scaffolding (see the
    // v1.6.0 panel plan's own note on this).
    { labelKey: "sanav.featureFlags", icon: Flag },
    { labelKey: "sanav.emailTemplates", icon: FileText, to: "/super-admin/email-templates" },
    // No separate in-app/push notification system exists — Email Templates
    // is the only templated-message feature on the platform.
    { labelKey: "sanav.notificationTemplates", icon: Bell },
  ] },
  { key: "support", labelKey: "sanav.secSupport", items: [
    { labelKey: "sanav.tickets", icon: LifeBuoy, to: "/super-admin/tickets" },
    // Feedback and contact messages are the same inbound-message concept as
    // Support Tickets — one real page, not three separate inboxes.
    { labelKey: "sanav.feedback", icon: MessageSquare, to: "/super-admin/tickets" },
    { labelKey: "sanav.contactMessages", icon: MessageCircle, to: "/super-admin/tickets" },
  ] },
  { key: "reports", labelKey: "sanav.secReports", items: [
    // Real MRR/ARR already live on the Dashboard and Subscription Plans pages.
    { labelKey: "sanav.revenue", icon: DollarSign, to: "/super-admin/plans" },
    // The real new-schools/new-exams trend already lives on Platform Analytics.
    { labelKey: "sanav.growth", icon: TrendingUp, to: "/super-admin/analytics" },
    // Usage-vs-plan-limit is exactly what Active Licenses already shows.
    { labelKey: "sanav.usage", icon: PieChart, to: "/super-admin/licenses" },
    // Active Licenses has a real CSV export button; nothing else on the
    // platform exports a broader report, so this points there rather than
    // a separate (and currently nonexistent) exports hub.
    { labelKey: "sanav.exports", icon: Download, to: "/super-admin/licenses" },
  ] },
  { key: "developer", labelKey: "sanav.secDeveloper", items: [
    // System Information already covers this exactly (Node version, OS,
    // memory, CPU, load average) — same page.
    { labelKey: "sanav.environment", icon: Code2, to: "/super-admin/system-info" },
    // No OpenAPI/Swagger spec exists to explore — would need real API
    // documentation infrastructure first, not just a UI shell.
    { labelKey: "sanav.apiExplorer", icon: Braces },
    { labelKey: "sanav.systemInformation", icon: Info, to: "/super-admin/system-info" },
  ] },
  { key: "profile", labelKey: "sanav.secProfile", items: [
    { labelKey: "sanav.profile", icon: UserCircle, to: "/super-admin/profile" },
  ] },
];

export function SuperAdminShell({ children }: { children: ReactNode }) {
  const t = useT();
  const { superAdmin, logout } = useSuperAdminAuth();
  const navigate = useNavigate();

  // A page without an address is shown greyed out with a "Soon" tag; several labels may lead to one real page
  // (the sidebar lights up only the first of them).
  const toItem = (i: NavItem) => ({
    key: i.labelKey, to: i.to, label: t(i.labelKey), icon: i.icon, external: i.external,
    soon: i.to ? undefined : t("sanav.soon"), hint: i.to ? undefined : t("sanav.comingSoon"),
  });
  const sections: NavSection[] = [
    { key: "top", items: [toItem(TOP_ITEM)] },
    ...GROUPS.map((g) => ({ key: g.key, label: t(g.labelKey), items: g.items.map(toItem) })),
  ];

  return (
    <div className="flex min-h-screen">
      <AppNav
        brand={{ name: "Oriole", subtitle: t("sanav.platformConsole") }}
        sections={sections}
        profile={{ name: superAdmin?.name ?? "", roleLabel: superAdmin?.email ?? "", avatarUrl: null, to: "/super-admin/profile" }}
        settings={{ to: "/super-admin/settings", label: t("nv.settings") }}
        shortcuts={[{ key: "sanav.institutions", text: t("nv.scSchoolsText"), button: t("nv.scSchoolsBtn") }]}
        onLogout={async () => { await logout(); navigate("/super-admin/login"); }}
        collapsedKey="orcalis-superadmin-nav-collapsed"
        openKey="orcalis-superadmin-nav-expanded"
      />

      <div className="min-w-0 flex-1 bg-[var(--bg)]">
        <main className="max-w-[1560px] px-4 py-5 [--app-header-h:0px] max-md:pb-28 print:max-w-none print:p-0 sm:px-6 sm:py-6">{children}</main>
      </div>
    </div>
  );
}