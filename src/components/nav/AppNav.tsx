import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Sidebar, type SidebarProps } from "@/components/nav/Sidebar";
import { MobileNav } from "@/components/nav/MobileNav";
import { QuickSearch } from "@/components/nav/QuickSearch";
import { activeItemKey, flatten, pickShortcut, type NavSection } from "@/lib/nav";

export interface AppNavProps {
  brand: SidebarProps["brand"];
  sections: NavSection[];
  profile: SidebarProps["profile"];
  settings: SidebarProps["settings"];
  /** Show the light/dark switch. A console fixed to the light theme turns it off. Default: shown. */
  themeToggle?: boolean;
  /** "dark" (default) or "light" (white panel) sidebar. */
  tone?: SidebarProps["tone"];
  /** The page this person uses most, in order of preference: the first one they can open becomes the shortcut card. */
  shortcuts: { key: string; text: string; button: string }[];
  onLogout: () => void;
  /** localStorage keys that remember whether the rail is collapsed and which headed sections are open. */
  collapsedKey: string;
  openKey: string;
}

/** Dispatch on `window` to open the Ctrl K page finder. */
export const OPEN_FINDER_EVENT = "oriole:open-finder";

const readFlag = (key: string) => { try { return localStorage.getItem(key) === "1"; } catch { return false; } };
const readMap = (key: string): Record<string, boolean> => { try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; } };

/** Everything navigational for a console: the desktop sidebar, the phone bar and the Ctrl K page finder. Each
 *  console (staff, student, Super Admin) just hands it its own pages and details. */
export function AppNav(p: AppNavProps) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const items = useMemo(() => flatten(p.sections), [p.sections]);
  const activeKey = activeItemKey(items, pathname);

  const [collapsed, setCollapsed] = useState(() => readFlag(p.collapsedKey));
  useEffect(() => { try { localStorage.setItem(p.collapsedKey, collapsed ? "1" : "0"); } catch { /* storage blocked: it still works, it just isn't remembered */ } }, [collapsed, p.collapsedKey]);

  // Headed sections can be folded. The section holding the current page opens the first time it becomes current,
  // without closing ones the person opened themselves.
  const [open, setOpen] = useState<Record<string, boolean>>(() => readMap(p.openKey));
  useEffect(() => { try { localStorage.setItem(p.openKey, JSON.stringify(open)); } catch { /* ignore */ } }, [open, p.openKey]);
  const activeSection = p.sections.find((s) => s.items.some((i) => i.key === activeKey))?.key;
  useEffect(() => {
    if (activeSection && open[activeSection] === undefined) setOpen((o) => ({ ...o, [activeSection]: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSection]);
  const openSections = useMemo(() => Object.fromEntries(p.sections.map((s) => [s.key, open[s.key] ?? s.key === activeSection])), [p.sections, open, activeSection]);
  const toggleSection = (key: string) => setOpen((o) => ({ ...o, [key]: !openSections[key] }));

  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearchOpen((o) => !o); } };
    // A search box elsewhere on the page (e.g. the student top bar) opens the same finder by sending this event.
    const onOpen = () => setSearchOpen(true);
    document.addEventListener("keydown", onKey);
    window.addEventListener(OPEN_FINDER_EVENT, onOpen);
    return () => { document.removeEventListener("keydown", onKey); window.removeEventListener(OPEN_FINDER_EVENT, onOpen); };
  }, []);

  const picked = pickShortcut(p.shortcuts, items);
  const shortcut = picked ? { target: picked.target, text: picked.wish.text, button: picked.wish.button } : null;

  return (
    <>
      <Sidebar brand={p.brand} sections={p.sections} activeKey={activeKey} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)}
        openSections={openSections} onToggleSection={toggleSection} profile={p.profile} settings={p.settings} themeToggle={p.themeToggle} tone={p.tone}
        shortcut={shortcut} onLogout={p.onLogout} />
      <MobileNav sections={p.sections} activeKey={activeKey} settings={p.settings} themeToggle={p.themeToggle} onLogout={p.onLogout} />
      <QuickSearch open={searchOpen} onClose={() => setSearchOpen(false)} sections={p.sections}
        onGo={(item) => { if (item.external && item.to) window.open(item.to, "_blank", "noopener"); else if (item.to) navigate(item.to); }} />
    </>
  );
}
