import { type ReactNode, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { BookOpen, BarChart3, Radio, CalendarClock, CalendarDays, LineChart, Award, Users, ClipboardCheck, GraduationCap, CalendarCheck, Bell, ShieldAlert, AlertTriangle, FileText, HeartPulse, Building2, ScrollText, Settings, LayoutDashboard, Users2, MessageSquareWarning, Webhook, Library, ShieldCheck, Gauge, UserCog, Megaphone, Layers, LifeBuoy, VenetianMask, Clock } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useT } from "@/lib/i18n";
import { can, type Cap } from "@/lib/roles";
import { AppNav } from "@/components/nav/AppNav";
import { capitalize, type NavItem as SidebarItem, type NavSection } from "@/lib/nav";
import { getRecent, peekRecent } from "@/lib/api";
import { clsx } from "clsx";

type NavItem = { to: string; labelKey: string; icon: typeof BookOpen; cap: Cap; badge?: boolean };
type NavGroup = { key: string; labelKey: string; items: NavItem[] };

const TOP_ITEM: NavItem = { to: "/admin/dashboard", labelKey: "anav.dashboard", icon: LayoutDashboard, cap: "dashboard" };

const GROUPS: NavGroup[] = [
  {
    key: "examinations",
    labelKey: "anav.secExamination",
    items: [
      { to: "/admin/exams", labelKey: "anav.examsLibrary", icon: BookOpen, cap: "exams" },
      { to: "/admin/exams-library", labelKey: "anav.questionBank", icon: Layers, cap: "exams" },
      { to: "/admin/scheduler", labelKey: "anav.scheduler", icon: CalendarClock, cap: "exams" },
      { to: "/admin/calendar", labelKey: "anav.calendar", icon: CalendarDays, cap: "exams" },
      { to: "/admin/results", labelKey: "anav.results", icon: BarChart3, cap: "results" },
      { to: "/admin/certificates", labelKey: "anav.certificates", icon: Award, cap: "results" },
    ],
  },
  {
    key: "grading",
    labelKey: "anav.secGrading",
    items: [
      { to: "/admin/grading", labelKey: "anav.grading", icon: ClipboardCheck, cap: "grading" },
      { to: "/admin/regrades", labelKey: "anav.regrades", icon: MessageSquareWarning, cap: "grading" },
    ],
  },
  {
    key: "monitoring",
    labelKey: "anav.secMonitoring",
    items: [
      { to: "/admin/live", labelKey: "anav.liveMonitor", icon: Radio, cap: "monitor", badge: true },
      { to: "/admin/violations", labelKey: "anav.violations", icon: AlertTriangle, cap: "monitor", badge: true },
      { to: "/admin/integrity", labelKey: "anav.integrity", icon: ShieldAlert, cap: "results" },
      { to: "/admin/system-health", labelKey: "anav.systemHealth", icon: HeartPulse, cap: "system" },
      { to: "/admin/reliability", labelKey: "anav.reliability", icon: Gauge, cap: "system" },
    ],
  },
  {
    key: "students",
    labelKey: "anav.secStudents",
    items: [
      { to: "/admin/candidates", labelKey: "anav.students", icon: Users, cap: "students" },
      { to: "/admin/classes", labelKey: "anav.classes", icon: Users2, cap: "exams" },
      { to: "/admin/attendance", labelKey: "anav.attendance", icon: CalendarCheck, cap: "students" },
      { to: "/admin/students", labelKey: "anav.studentRecords", icon: GraduationCap, cap: "students" },
    ],
  },
  {
    key: "library",
    labelKey: "anav.secLibrary",
    items: [
      { to: "/admin/library", labelKey: "anav.library", icon: Library, cap: "org" },
    ],
  },
  {
    key: "communication",
    labelKey: "anav.secCommunication",
    items: [
      { to: "/admin/inbox", labelKey: "anav.inbox", icon: Bell, cap: "dashboard" },
      { to: "/admin/communication", labelKey: "anav.communication", icon: Megaphone, cap: "communication" },
    ],
  },
  {
    key: "reports",
    labelKey: "anav.secReportsAnalytics",
    items: [
      { to: "/admin/analytics", labelKey: "anav.analytics", icon: LineChart, cap: "results" },
      { to: "/admin/reports", labelKey: "anav.reports", icon: FileText, cap: "results" },
    ],
  },
  {
    key: "administration",
    labelKey: "anav.secAdministration",
    items: [
      { to: "/admin/organization", labelKey: "anav.organization", icon: Building2, cap: "org" },
      { to: "/admin/team", labelKey: "anav.team", icon: UserCog, cap: "org" },
      { to: "/admin/roles", labelKey: "anav.roles", icon: ShieldCheck, cap: "org" },
      { to: "/admin/integrations", labelKey: "anav.integrations", icon: Webhook, cap: "org" },
      { to: "/admin/audit-logs", labelKey: "anav.auditLogs", icon: ScrollText, cap: "org" },
      { to: "/admin/support", labelKey: "anav.support", icon: LifeBuoy, cap: "org" },
      { to: "/admin/settings", labelKey: "anav.settings", icon: Settings, cap: "org" },
    ],
  },
];

const toSidebarItem = (i: NavItem, label: string, badge?: string): SidebarItem => ({ key: i.to, to: i.to, label, icon: i.icon, badge });

export function AdminShell({ children }: { children: ReactNode; wide?: boolean }) {
  const t = useT();
  const { user, logout, endImpersonation } = useAuth();
  const navigate = useNavigate();
  const [endingImp, setEndingImp] = useState(false);
  // Real trial status for this school — powers the trial banner below.
  // null while loading or for a non-trial school. Every page builds its own copy of this shell, so the answer is reused for a minute
  // instead of being asked for again on every click (and the banner is there straight away, not after a wait).
  type License = { licenseStatus: string | null; planName: string | null; daysLeft: number | null };
  const [license, setLicense] = useState<License | null>(() => peekRecent<License>("/my/license-status") ?? null);
  useEffect(() => { getRecent<License>("/my/license-status").then(setLicense).catch(() => {}); }, []);

  // Only the pages this person's role may open.
  const role = user?.role;
  const sections: NavSection[] = [
    ...(can(role, TOP_ITEM.cap) ? [{ key: "top", items: [toSidebarItem(TOP_ITEM, t(TOP_ITEM.labelKey))] }] : []),
    ...GROUPS
      .map((g) => ({ key: g.key, label: t(g.labelKey), items: g.items.filter((i) => can(role, i.cap)).map((i) => toSidebarItem(i, t(i.labelKey), i.badge ? t("anav.live") : undefined)) }))
      .filter((s) => s.items.length > 0),
  ];

  return (
    <div className="flex min-h-screen">
      <AppNav
        brand={{ name: "Oriole", subtitle: t("anav.adminConsole") }}
        sections={sections}
        profile={{ name: user?.name ?? "", roleLabel: capitalize(user?.role ?? ""), avatarUrl: user?.avatarUrl, to: "/admin/account" }}
        settings={{ to: can(role, "org") ? "/admin/settings" : "/admin/account", label: t("nv.settings") }}
        shortcuts={[
          { key: "/admin/grading", text: t("nv.scGradingText"), button: t("nv.scGradingBtn") },
          { key: "/admin/live", text: t("nv.scLiveText"), button: t("nv.scLiveBtn") },
          { key: "/admin/exams", text: t("nv.scManageText"), button: t("nv.scManageBtn") },
        ]}
        onLogout={async () => { await logout(); navigate("/login"); }}
        collapsedKey="orcalis-nav-collapsed"
        openKey="orcalis-nav-expanded"
      />

      {/* Content */}
      <div className="min-w-0 flex-1 bg-[var(--bg)]">
        {user?.impersonatedBy && (
          <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-sm text-amber-300 print:hidden">
            <span className="inline-flex items-center gap-1.5">
              <VenetianMask className="h-4 w-4 shrink-0" />
              {t("anav.impersonating", { admin: user.name, superAdmin: user.impersonatedBy.superAdminName })}
            </span>
            <button
              onClick={async () => { setEndingImp(true); try { await endImpersonation(); navigate("/super-admin/institutions"); } finally { setEndingImp(false); } }}
              disabled={endingImp}
              className="shrink-0 rounded-lg border border-amber-400/40 px-2.5 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              {t("anav.endImpersonation")}
            </button>
          </div>
        )}
        {license?.licenseStatus === "trial" && license.daysLeft !== null && (
          <div className={clsx(
            "sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm print:hidden",
            license.daysLeft <= 2 ? "border-rose-500/30 bg-rose-500/15 text-rose-300" : "border-brand-500/30 bg-brand-500/10 text-brand-400",
          )}>
            <span className="inline-flex items-center gap-1.5">
              <Clock className="h-4 w-4 shrink-0" />
              {license.daysLeft > 0
                ? `${license.daysLeft} day${license.daysLeft === 1 ? "" : "s"} left in your free trial${license.planName ? ` (${license.planName})` : ""} — upgrade to keep full access.`
                : "Your free trial has ended — contact your platform administrator to upgrade."}
            </span>
          </div>
        )}
        <main className="max-w-[1560px] px-4 py-5 [--app-header-h:0px] max-md:pb-28 print:max-w-none print:p-0 sm:px-6 sm:py-6">{children}</main>
      </div>
    </div>
  );
}