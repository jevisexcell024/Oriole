import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { LayoutGrid, X, Settings, Sun, Moon, LogOut } from "lucide-react";
import { useT } from "@/lib/i18n";
import { useTheme } from "@/lib/theme";
import { flatten, isOpenable, mobileSlots, type NavItem, type NavSection } from "@/lib/nav";
import { clsx } from "clsx";

export interface MobileNavProps {
  sections: NavSection[];
  activeKey: string | null;
  settings: { to: string; label: string } | null;
  /** Show the light/dark switch in the sheet. Default: shown. */
  themeToggle?: boolean;
  onLogout: () => void;
}

/** On phones the sidebar is replaced by a floating bar: four page slots plus "More", which opens a sheet with every page. */
export function MobileNav({ sections, activeKey, settings, themeToggle, onLogout }: MobileNavProps) {
  const t = useT();
  const { pathname } = useLocation();
  const { theme, toggle } = useTheme();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const items = flatten(sections);
  const slots = mobileSlots(items, activeKey);
  const settingsActive = !!settings && (pathname === settings.to || pathname.startsWith(settings.to + "/"));

  // Close after moving to another page.
  useEffect(() => { setOpen(false); }, [pathname]);

  // While the sheet is open: lock the page behind it, move focus into it, keep Tab inside it, close on Escape.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panelRef.current?.querySelector<HTMLElement>("[data-close]")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); return; }
      if (e.key !== "Tab" || !panelRef.current) return;
      const f = [...panelRef.current.querySelectorAll<HTMLElement>("a[href],button:not([disabled])")];
      if (f.length === 0) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prevOverflow; previous?.focus?.(); };
  }, [open]);

  const sheetRow = "group flex w-full items-center gap-3 rounded-xl bg-white/[0.06] px-4 py-3 text-sm font-medium text-[#DCE8EA] hover:bg-white/10";
  const themeLabel = theme === "dark" ? t("nv.lightMode") : t("nv.darkMode");

  const tile = (item: NavItem) => {
    const active = item.key === activeKey;
    const base = "flex flex-col items-center gap-1.5 rounded-xl p-3 text-center text-[11px] font-medium leading-tight";
    if (!isOpenable(item) || item.external) {
      return item.external && item.to ? (
        <a key={item.key} href={item.to} target="_blank" rel="noopener noreferrer" className={clsx(base, "bg-white/[0.06] text-[#DCE8EA]")}>
          <item.icon className="h-5 w-5" aria-hidden="true" /><span className="line-clamp-2">{item.label}</span>
        </a>
      ) : (
        <span key={item.key} title={item.locked ?? item.hint} aria-disabled="true" className={clsx(base, "cursor-not-allowed bg-white/[0.03] text-[#5A6870]")}>
          <item.icon className="h-5 w-5" aria-hidden="true" /><span className="line-clamp-2">{item.label}</span>
        </span>
      );
    }
    return (
      <Link key={item.key} to={item.to!} aria-current={active ? "page" : undefined}
        className={clsx(base, active ? "bg-brand-500 text-[var(--brand-ink)]" : "bg-white/[0.06] text-[#DCE8EA] hover:bg-white/10")}>
        <item.icon className="h-5 w-5" aria-hidden="true" /><span className="line-clamp-2">{item.label}</span>
      </Link>
    );
  };

  return (
    <>
      <nav aria-label={t("nv.mobile")} className="fixed inset-x-3 bottom-3 z-40 rounded-[22px] bg-[#111110] p-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] text-[#DCE8EA] md:hidden print:hidden">
        <ul className="grid gap-1" style={{ gridTemplateColumns: `repeat(${slots.length + 1}, minmax(0, 1fr))` }}>
          {slots.map((item) => {
            const active = item.key === activeKey;
            return (
              <li key={item.key}>
                <Link to={item.to!} aria-current={active ? "page" : undefined} title={item.label} className="flex flex-col items-center justify-center rounded-2xl py-2">
                  <span className={clsx("flex h-8 w-8 items-center justify-center rounded-xl transition-colors", active ? "bg-brand-500/15 text-brand-400" : "text-[#9FBCC2]")}>
                    <item.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className={clsx("overflow-hidden whitespace-nowrap text-[11px] font-bold leading-none text-brand-400 transition-all duration-300", active ? "mt-1 max-h-4 opacity-100" : "max-h-0 opacity-0")}>{item.label}</span>
                  {!active && <span className="sr-only">{item.label}</span>}
                </Link>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} title={t("nv.more")} className="flex w-full flex-col items-center justify-center rounded-2xl py-2">
              <span className={clsx("relative flex h-8 w-8 items-center justify-center rounded-xl transition-colors", settingsActive || open ? "bg-brand-500/15 text-brand-400" : "text-[#9FBCC2]")}>
                <LayoutGrid className="h-5 w-5" aria-hidden="true" />
              </span>
              <span className={clsx("overflow-hidden whitespace-nowrap text-[11px] font-bold leading-none text-brand-400 transition-all duration-300", settingsActive ? "mt-1 max-h-4 opacity-100" : "max-h-0 opacity-0")}>{t("nv.more")}</span>
              {!settingsActive && <span className="sr-only">{t("nv.more")}</span>}
            </button>
          </li>
        </ul>
      </nav>

      {open && (
        <div className="fixed inset-0 z-50 md:hidden print:hidden">
          {/* The dark overlay is deliberately not clickable: the sheet closes with its button, Escape, or by choosing a page. */}
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" aria-hidden="true" />
          <div ref={panelRef} role="dialog" aria-modal="true" aria-label={t("nv.menu")}
            className="absolute inset-x-0 bottom-0 flex max-h-[88vh] flex-col rounded-t-[24px] bg-[#111110] p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-[#DCE8EA]">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold text-white">{t("nv.menu")}</h2>
              <button type="button" data-close onClick={() => setOpen(false)} aria-label={t("nv.close")} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.08] text-white hover:bg-white/15">
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
              {sections.map((s) => (
                <section key={s.key}>
                  {s.label && <h3 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-[#9FBCC2]">{s.label}</h3>}
                  <div className="grid grid-cols-3 gap-2">{s.items.map(tile)}</div>
                </section>
              ))}
              <div className="space-y-2 pt-1">
                {settings && <Link to={settings.to} className={sheetRow}><Settings className="h-[18px] w-[18px]" aria-hidden="true" /><span className="flex-1">{settings.label}</span></Link>}
                {themeToggle !== false && (
                  <button type="button" onClick={toggle} className={sheetRow}>
                    {theme === "dark" ? <Sun className="h-[18px] w-[18px]" aria-hidden="true" /> : <Moon className="h-[18px] w-[18px]" aria-hidden="true" />}<span className="flex-1 text-start">{themeLabel}</span>
                  </button>
                )}
                <button type="button" onClick={onLogout} className={sheetRow}><LogOut className="h-[18px] w-[18px]" aria-hidden="true" /><span className="flex-1 text-start">{t("nv.signOut")}</span></button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
