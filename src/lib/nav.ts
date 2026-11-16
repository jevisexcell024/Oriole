import type { LucideIcon } from "lucide-react";

// Pure helpers for the sidebar, phone bar and quick search, kept free of React so they can be tested.

export interface NavItem {
  key: string;
  /** Where it goes. No `to` = shown, but disabled. */
  to?: string;
  label: string;
  icon: LucideIcon;
  /** Opens in a new tab (an outside link). */
  external?: boolean;
  /** A small tag on the row, e.g. "Live". */
  badge?: string;
  /** Set while the page can't be opened right now (e.g. the library during an exam): the reason, shown as a tooltip. */
  locked?: string;
  /** Text for a "Soon" pill on a page that isn't built yet. */
  soon?: string;
  /** Tooltip for a page that is shown but can't be opened. */
  hint?: string;
}
export interface NavSection {
  key: string;
  /** Heading. Omit for a section that is just a list of rows (e.g. the dashboard on its own). */
  label?: string;
  /** Headed sections can be folded away. */
  items: NavItem[];
}

export const isOpenable = (i: NavItem) => !!i.to && !i.locked;
export const flatten = (sections: NavSection[]): NavItem[] => sections.flatMap((s) => s.items);

/** The one item that is "the current page": the first whose address matches the path (the address itself, or
 *  anything below it). Several labels can lead to one page, and only the first lights up. */
export function activeItemKey(items: NavItem[], pathname: string): string | null {
  return items.find((i) => i.to && !i.external && (pathname === i.to || pathname.startsWith(i.to + "/")))?.key ?? null;
}

/** The pages for the phone bar's four slots: the first four, but the current page always gets one, taking the
 *  fourth when it isn't already among them. */
export function mobileSlots(items: NavItem[], activeKey: string | null, slots = 4): NavItem[] {
  // Outside links open in a new tab, so they can't stand in for "the page you're on".
  const usable = items.filter((i) => isOpenable(i) && !i.external);
  const first = usable.slice(0, slots);
  const active = activeKey ? usable.find((i) => i.key === activeKey) : undefined;
  if (!active || first.some((i) => i.key === active.key)) return first;
  return [...first.slice(0, slots - 1), active];
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Pages matching what was typed: names that start with it first, then names that contain it, then section names. */
export function searchPages(sections: NavSection[], query: string, limit = 8): { item: NavItem; section?: string }[] {
  const q = fold(query.trim());
  const all = sections.flatMap((s) => s.items.filter(isOpenable).map((item) => ({ item, section: s.label })));
  if (!q) return all.slice(0, limit);
  const rank = (e: { item: NavItem; section?: string }) => {
    const name = fold(e.item.label);
    if (name.startsWith(q)) return 0;
    if (name.split(/\s+/).some((w) => w.startsWith(q))) return 1;
    if (name.includes(q)) return 2;
    if (e.section && fold(e.section).includes(q)) return 3;
    return -1;
  };
  return all
    .map((e) => ({ e, r: rank(e) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r)
    .map((x) => x.e)
    .slice(0, limit);
}

/** "" for none, the number up to 99, "99+" above. */
export const unreadBadge = (n: number): string => (n <= 0 ? "" : n > 99 ? "99+" : String(n));

export const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const initials = (name?: string | null): string =>
  (name ?? "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

/** How many notifications are newer than the moment the person last marked everything as seen. */
export function countUnread(items: { at: string }[], seen: string): number {
  return items.filter((n) => !seen || (!!n.at && n.at > seen)).length;
}

/** The first of the wanted pages the person can actually open, or null. */
export function pickShortcut<T extends { key: string }>(wanted: T[], items: NavItem[]): { target: NavItem; wish: T } | null {
  for (const wish of wanted) {
    const target = items.find((i) => i.key === wish.key && isOpenable(i));
    if (target) return { target, wish };
  }
  return null;
}
