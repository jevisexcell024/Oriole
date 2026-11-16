import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Settings, Sun, Moon, LogOut, PanelLeftClose, PanelLeftOpen, ChevronDown, ChevronsUpDown, CalendarCheck, Lock } from "lucide-react";
import { BrandMark } from "@/components/BrandMark";
import { AnimatedIcon } from "@/components/nav/AnimatedIcon";
import { useT } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { initials, type NavItem, type NavSection } from "@/lib/nav";
import { clsx } from "clsx";

export interface SidebarProps {
  brand: { name: string; subtitle?: string };
  sections: NavSection[];
  activeKey: string | null;
  /** The resting state. A collapsed rail still opens over the page while the pointer or keyboard focus is on it. */
  collapsed: boolean;
  onToggle: () => void;
  openSections: Record<string, boolean>;
  onToggleSection: (key: string) => void;
  /** `to` makes the chip a link. Leave it out for a plain, unclickable name tag. */
  profile: { name: string; roleLabel: string; avatarUrl?: string | null; to?: string };
  /** Show the light/dark switch. A console fixed to the light theme turns it off. Default: shown. */
  themeToggle?: boolean;
  /** "dark" (default) or "light" (white panel). */
  tone?: Tone;
  settings: { to: string; label: string } | null;
  shortcut: { target: NavItem; text: string; button: string } | null;
  onLogout: () => void;
}

const ROW = "group relative flex w-full items-center gap-3 rounded-lg py-2 text-[13px] font-medium transition-colors";

/** The two looks. Dark is the staff and Super Admin panel; light (white panel, navy active row) is the student portal. */
const TONES = {
  dark: {
    panel: "bg-[#111110] text-[#DCE8EA]",
    idle: "text-[#C9D6DA] hover:bg-white/[0.06] hover:text-white",
    active: "bg-white/10 font-bold text-white",
    activeIcon: "text-brand-400",
    disabled: "text-[#5A6870]",
    soon: "bg-white/[0.06] text-[#8A97A0]",
    outline: "outline-white/15",
    brandName: "text-white",
    brandSub: "text-[#9FBCC2]",
    toggle: "text-[#9FBCC2] hover:bg-white/[0.08] hover:text-white",
    menuLabel: "text-[#6E7C87]",
    secHead: "text-[#9FBCC2] hover:text-white",
    sep: "bg-white/10",
    card: "bg-white/[0.06]",
    cardTitle: "text-[#9FBCC2]",
    cardDate: "text-[#6E7C87]",
    cardText: "text-[#DCE8EA]",
    cardBtn: "bg-brand-500 text-[var(--brand-ink)]",
    rule: "border-white/10",
    tagName: "text-white",
    tagSub: "text-[#9FBCC2]",
  },
  light: {
    // The student portal palette: white panel, forest-green active row with cream text, a cream card with a sunshine button.
    panel: "border border-[#EADFC2] bg-white text-[#12261A]",
    idle: "text-[#4F5C4B] hover:bg-[#F5EDD9] hover:text-[#12261A]",
    active: "bg-[#19532B] font-bold text-[#F8F2E3]",
    activeIcon: "",
    disabled: "text-[#B5B8A8]",
    soon: "bg-[#F3E8CC] text-[#6B5A22]",
    outline: "outline-[#E2D6B4]",
    brandName: "text-[#12261A]",
    brandSub: "text-[#5B6656]",
    toggle: "text-[#5B6656] hover:bg-[#F5EDD9] hover:text-[#12261A]",
    menuLabel: "text-[#7C8576]",
    secHead: "text-[#5B6656] hover:text-[#12261A]",
    sep: "bg-[#EADFC2]",
    card: "bg-[#F3E8CC]",
    cardTitle: "text-[#19532B]",
    cardDate: "text-[#5B6656]",
    cardText: "text-[#12261A]",
    cardBtn: "bg-[#19532B] text-[#F8F2E3]",
    rule: "border-[#EADFC2]",
    tagName: "text-[#12261A]",
    tagSub: "text-[#5B6656]",
  },
} as const;
type Tone = keyof typeof TONES;

const rowClass = (k: (typeof TONES)[Tone], active: boolean, compact: boolean) =>
  clsx(ROW, compact ? "justify-center px-0" : "px-3", active ? k.active : k.idle);

/** The floating sidebar: a rounded panel that can rest as a narrow icon rail and opens over the page (without
 *  pushing it) while the pointer or keyboard focus is on it. */
export function Sidebar(p: SidebarProps) {
  const t = useT();
  const { theme, toggle } = useTheme();
  const k = TONES[p.tone ?? "dark"];
  const [hovering, setHovering] = useState(false);
  const expanded = !p.collapsed || hovering;
  // Labels appear at once as the panel grows, but only disappear after the width animation has finished, so nothing jumps.
  const [labels, setLabels] = useState(expanded);
  useEffect(() => {
    if (expanded) { setLabels(true); return; }
    const id = setTimeout(() => setLabels(false), 220);
    return () => clearTimeout(id);
  }, [expanded]);
  const compact = !labels;
  const floating = p.collapsed && expanded;

  const rowLabel = (label: string) => (compact ? <span className="sr-only">{label}</span> : <span className="flex-1 truncate text-start">{label}</span>);

  const renderItem = (item: NavItem) => {
    const active = item.key === p.activeKey;
    const icon = <AnimatedIcon icon={item.icon} effect="pop" className={clsx("h-[18px] w-[18px]", active && k.activeIcon)} />;
    const dot = item.badge && compact ? <span aria-hidden className="absolute end-2 top-1.5 h-2 w-2 rounded-full bg-rose-400" /> : null;
    const pill = item.badge && !compact
      ? <span className="shrink-0 rounded-full bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-rose-400">{item.badge}</span>
      : null;

    if (!item.to || item.locked) {
      return (
        <span key={item.key} title={item.locked ?? item.hint ?? item.label} aria-disabled="true" className={clsx(ROW, compact ? "justify-center px-0" : "px-3", "cursor-not-allowed", k.disabled)}>
          <item.icon className="h-[18px] w-[18px]" aria-hidden="true" />
          {rowLabel(item.label)}
          {!compact && (item.locked ? <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : item.soon ? <span className={clsx("shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide", k.soon)}>{item.soon}</span> : null)}
        </span>
      );
    }
    const inner = <>{icon}{rowLabel(item.label)}{pill}{dot}</>;
    return item.external ? (
      <a key={item.key} href={item.to} target="_blank" rel="noopener noreferrer" title={compact ? item.label : undefined} className={rowClass(k, false, compact)}>{inner}</a>
    ) : (
      <Link key={item.key} to={item.to} title={compact ? item.label : undefined} aria-current={active ? "page" : undefined} className={rowClass(k, active, compact)}>{inner}</Link>
    );
  };

  const themeLabel = theme === "dark" ? t("nv.lightMode") : t("nv.darkMode");

  return (
    <div className={clsx("sticky top-4 z-30 my-4 ms-4 hidden h-[calc(100vh-2rem)] shrink-0 self-start transition-[width] duration-300 ease-out md:block print:hidden", p.collapsed ? "w-[76px]" : "w-[272px]")}>
      <aside
        aria-label={t("nv.sidebar")}
        onMouseEnter={() => p.collapsed && setHovering(true)}
        onMouseLeave={() => setHovering(false)}
        onFocus={() => p.collapsed && setHovering(true)}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHovering(false); }}
        className={clsx(
          "absolute start-0 top-0 flex h-full flex-col gap-1 overflow-hidden whitespace-nowrap rounded-[20px] p-3 transition-[width] duration-300 ease-out",
          k.panel,
          expanded ? "w-[272px]" : "w-[76px]",
          // No drop shadow, so while the rail is open over the page a faint outline marks its edge instead.
          floating && clsx("outline outline-1 -outline-offset-1", k.outline),
        )}
      >
        {/* 1. Brand row + collapse toggle */}
        <div className={clsx("flex items-center gap-2.5 pb-2", compact ? "flex-col" : "px-1")}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white p-1"><BrandMark className="h-full w-full object-contain" /></span>
          {!compact && (
            <span className="min-w-0 flex-1 leading-tight">
              <span className={clsx("block truncate text-[15px] font-bold tracking-tight", k.brandName)}>{p.brand.name}</span>
              {p.brand.subtitle && <span className={clsx("block truncate text-[11px] font-medium", k.brandSub)}>{p.brand.subtitle}</span>}
            </span>
          )}
          <button type="button" onClick={p.onToggle} aria-label={p.collapsed ? t("nv.keepOpen") : t("nv.collapse")} title={p.collapsed ? t("nv.keepOpen") : t("nv.collapse")}
            className={clsx("group flex h-8 w-8 shrink-0 items-center justify-center rounded-lg", k.toggle)}>
            <AnimatedIcon icon={p.collapsed ? PanelLeftOpen : PanelLeftClose} effect="nudge" />
          </button>
        </div>

        {/* 3. Menu label + 4. page list (the only part that scrolls) */}
        {!compact && <p className={clsx("px-3 pb-0.5 pt-2 text-[10px] font-bold uppercase tracking-wider", k.menuLabel)}>{t("nv.menu")}</p>}
        {/* The bottom edge fades out, so a list that is cut off there visibly continues. */}
        <nav aria-label={t("nv.main")} className="scrollbar-none min-h-0 flex-1 space-y-0.5 overflow-y-auto pb-5 [mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)]">
          {p.sections.map((s, si) => {
            const open = compact || !s.label || p.openSections[s.key];
            return (
              <div key={s.key} className={clsx(si > 0 && (s.label ? "pt-1" : "pt-0.5"))}>
                {s.label && (compact ? (
                  si > 0 && <div role="separator" className={clsx("mx-3 my-1.5 h-px", k.sep)} />
                ) : (
                  <button type="button" onClick={() => p.onToggleSection(s.key)} aria-expanded={!!open}
                    className={clsx("flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider", k.secHead)}>
                    <span className="truncate">{s.label}</span>
                    <ChevronDown className={clsx("h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-180")} aria-hidden="true" />
                  </button>
                ))}
                {open && <div className="space-y-0.5">{s.items.map(renderItem)}</div>}
              </div>
            );
          })}
        </nav>

        {/* 5. The one thing this role does most */}
        {p.shortcut && (
          compact ? (
            <Link to={p.shortcut.target.to!} title={p.shortcut.button} aria-label={p.shortcut.button}
              className={clsx("mx-auto hidden h-11 w-11 shrink-0 items-center justify-center rounded-full [@media(min-height:700px)]:flex", k.cardBtn)}>
              <CalendarCheck className="h-5 w-5" aria-hidden="true" />
            </Link>
          ) : (
            <div className={clsx("hidden shrink-0 rounded-xl p-3 [@media(min-height:820px)]:block", k.card)}>
              <p className={clsx("text-[11px] font-bold uppercase tracking-wider", k.cardTitle)}>{t("nv.today")}</p>
              <p className={clsx("text-xs", k.cardDate)}>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</p>
              <p className={clsx("mt-2 whitespace-normal text-[13px] leading-snug", k.cardText)}>{p.shortcut.text}</p>
              <Link to={p.shortcut.target.to!} className={clsx("mt-3 flex h-9 items-center justify-center rounded-full px-4 text-[13px] font-bold hover:opacity-90", k.cardBtn)}>{p.shortcut.button}</Link>
            </div>
          )
        )}

        {/* 6. Preferences */}
        <div className="shrink-0 space-y-0.5 pt-1">
          {p.settings && (
            <Link to={p.settings.to} title={compact ? p.settings.label : undefined} className={rowClass(k, false, compact)}>
              <AnimatedIcon icon={Settings} effect="spin" />{rowLabel(p.settings.label)}
            </Link>
          )}
          {p.themeToggle !== false && (
            <button type="button" onClick={toggle} title={compact ? themeLabel : undefined} className={rowClass(k, false, compact)}>
              <AnimatedIcon icon={theme === "dark" ? Sun : Moon} effect="spin" />{rowLabel(themeLabel)}
            </button>
          )}
          <button type="button" onClick={p.onLogout} title={compact ? t("nv.signOut") : undefined} className={rowClass(k, false, compact)}>
            <AnimatedIcon icon={LogOut} effect="nudge" />{rowLabel(t("nv.signOut"))}
          </button>
        </div>

        {/* 7. Signed-in chip */}
        {p.profile.to ? (
          <Link to={p.profile.to} title={compact ? p.profile.name : undefined}
            className={clsx("group flex shrink-0 items-center gap-2.5 rounded-xl p-2 hover:opacity-90", k.card, compact && "justify-center")}>
            <Avatar name={p.profile.name} url={p.profile.avatarUrl} />
            {compact ? <span className="sr-only">{p.profile.name}</span> : (
              <>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className={clsx("block truncate text-[13px] font-semibold", k.tagName)}>{p.profile.name}</span>
                  <span className={clsx("block truncate text-[11px]", k.tagSub)}>{p.profile.roleLabel}</span>
                </span>
                <ChevronsUpDown className="h-4 w-4 shrink-0 text-[#6E7C87]" aria-hidden="true" />
              </>
            )}
          </Link>
        ) : (
          // A plain name tag: not a link, no arrows, nothing happens on click. A thin rule above sets it apart from the buttons.
          <div title={compact ? p.profile.name : undefined}
            className={clsx("flex shrink-0 select-none items-center gap-3 border-t px-1 pb-1 pt-3", k.rule, compact && "justify-center px-0")}>
            <Avatar name={p.profile.name} url={p.profile.avatarUrl} size={40} />
            {compact ? <span className="sr-only">{p.profile.name}</span> : (
              <span className="min-w-0 flex-1 leading-tight">
                <span className={clsx("block truncate text-sm font-bold", k.tagName)}>{p.profile.name}</span>
                <span className={clsx("mt-0.5 block truncate text-[11px]", k.tagSub)}>{p.profile.roleLabel}</span>
              </span>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

export function Avatar({ name, url, size = 36 }: { name: string; url?: string | null; size?: number }): ReactNode {
  return url
    ? <img src={url} alt="" style={{ width: size, height: size }} className="shrink-0 rounded-full object-cover" />
    : <span style={{ width: size, height: size }} className="flex shrink-0 items-center justify-center rounded-full bg-brand-500 text-[13px] font-bold text-[var(--brand-ink)]">{initials(name)}</span>;
}
