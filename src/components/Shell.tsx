import { type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  LayoutDashboard, BookOpen, BarChart3, CalendarDays, CalendarCheck, Megaphone, Bell,
  MessageCircle, Library, GraduationCap, Clock, Dumbbell, Search,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { NotificationsBell } from "@/components/Announcements";
import { AppNav, OPEN_FINDER_EVENT } from "@/components/nav/AppNav";
import { capitalize, type NavSection } from "@/lib/nav";
import { useT } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useExamLock } from "@/lib/examLock";
import { PendingAnswersBanner } from "@/components/PendingAnswersBanner";

// Student portal navigation, grouped into sections. (Certificates are reached
// via an in-page link rather than the sidebar.)
type NavSectionDef = { key?: string; titleKey?: string; items: { to: string; labelKey: string; icon: typeof LayoutDashboard; lockable?: boolean; disabled?: boolean }[] };
const NAV_SECTIONS: NavSectionDef[] = [
  { items: [
    { to: "/dashboard", labelKey: "nav.dashboard", icon: LayoutDashboard },
    { to: "/exams", labelKey: "nav.myExams", icon: BookOpen },
    { to: "/practice", labelKey: "nav.practiceTests", icon: Dumbbell },
    { to: "/calendar", labelKey: "nav.calendar", icon: CalendarDays },
    { to: "/results", labelKey: "nav.myResults", icon: BarChart3 },
    { to: "/attendance", labelKey: "nav.attendance", icon: CalendarCheck },
  ] },
  { key: "communication", titleKey: "nav.sectionCommunication", items: [
    { to: "/announcements", labelKey: "nav.announcements", icon: Megaphone },
    { to: "/inbox", labelKey: "nav.inbox", icon: Bell },
    { to: "/chat", labelKey: "nav.chat", icon: MessageCircle, disabled: true },
  ] },
  { key: "studyMaterials", titleKey: "nav.sectionStudyMaterials", items: [
    { to: "/library", labelKey: "nav.library", icon: Library, lockable: true },
    { to: "/learning-materials", labelKey: "nav.learningMaterials", icon: GraduationCap },
    { to: "/timetable", labelKey: "nav.timetable", icon: Clock },
  ] },
];

export function Shell({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const t = useT();
  const navigate = useNavigate();
  const examLocked = useExamLock();

  // The pages for the sidebar. A page that can't be opened right now (the library during an exam,
  // or one that isn't built yet) stays in the list, greyed out, with the reason as its tooltip.
  const sections: NavSection[] = NAV_SECTIONS.map((s, i) => ({
    key: s.key ?? `main${i}`,
    label: s.titleKey ? t(s.titleKey) : undefined,
    items: s.items.map((n) => ({
      key: n.to,
      to: n.disabled ? undefined : n.to,
      label: t(n.labelKey),
      icon: n.icon,
      locked: !n.disabled && n.lockable && examLocked ? t("nav.lockedDuringExam") : undefined,
      soon: n.disabled ? "Soon" : undefined,
      hint: n.disabled ? t("nav.comingSoon") : undefined,
    })),
  }));

  return (
    <div className="force-light student-ui flex min-h-screen text-[var(--fg)]">
      <AppNav
        brand={{ name: "Oriole", subtitle: t("nav.studentPortal") }}
        sections={sections}
        profile={{ name: user?.name ?? "", roleLabel: user?.email ?? capitalize(user?.role ?? ""), avatarUrl: user?.avatarUrl }}
        themeToggle={false}
        tone="light"
        settings={{ to: "/profile", label: t("nav.profile") }}
        shortcuts={[{ key: "/exams", text: t("nv.scExamsText"), button: t("nv.scExamsBtn") }]}
        onLogout={async () => { await logout(); navigate("/portal"); }}
        collapsedKey="orcalis-nav-collapsed"
        openKey="orcalis-student-nav-expanded"
      />

      <div className="min-w-0 flex-1 bg-[var(--bg)]">
        {/* Top bar: the page finder (same one as Ctrl K), language, announcements. The greeting lives on the dashboard itself. */}
        <header className="flex items-center gap-3 px-4 pt-4 sm:px-6 md:pr-6 md:pt-5">
          <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_FINDER_EVENT))} aria-label={t("nv.search")}
            className="flex h-12 min-w-0 max-w-[640px] flex-1 items-center gap-3 rounded-full border border-[var(--border)] bg-[var(--card)] px-5 text-start text-sm text-[var(--muted)] transition-colors hover:border-[var(--border-strong)]">
            <Search className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{t("nv.searchPlaceholder")}</span>
            <kbd className="hidden shrink-0 rounded-md bg-[var(--card-2)] px-1.5 py-0.5 text-[10px] font-semibold sm:inline">Ctrl K</kbd>
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <LanguageSwitcher themed className="hidden sm:inline-flex" />
            <NotificationsBell />
          </div>
        </header>
        <main className="max-w-[1400px] px-4 py-5 [--app-header-h:0px] max-md:pb-28 sm:px-6 sm:py-6">
          <PendingAnswersBanner />
          {children}
        </main>
      </div>
    </div>
  );
}
