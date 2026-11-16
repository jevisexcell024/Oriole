import { useEffect, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import { useT } from "@/lib/i18n";
import { searchPages, type NavItem, type NavSection } from "@/lib/nav";
import { clsx } from "clsx";

/** A quick page finder (Ctrl K): type part of a page's name, pick one with the arrow keys or the mouse. */
export function QuickSearch({ open, onClose, sections, onGo }: { open: boolean; onClose: () => void; sections: NavSection[]; onGo: (item: NavItem) => void }) {
  const t = useT();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const results = useMemo(() => searchPages(sections, q), [sections, q]);

  useEffect(() => { if (open) { setQ(""); setSel(0); setTimeout(() => inputRef.current?.focus(), 0); } }, [open]);
  useEffect(() => { setSel(0); }, [q]);
  if (!open) return null;

  const go = (item: NavItem) => { onClose(); onGo(item); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(results.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter" && results[sel]) { e.preventDefault(); go(results[sel].item); }
    else if (e.key === "Escape") { e.preventDefault(); onClose(); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-black/50 px-4 pt-[12vh] print:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={t("nv.search")} onKeyDown={onKey}
        className="w-full max-w-lg overflow-hidden rounded-xl border border-[var(--border-strong)] bg-[var(--card)] text-[var(--fg)]">
        <div className="flex items-center gap-3 border-b border-[var(--border)] px-4">
          <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("nv.searchPlaceholder")} aria-label={t("nv.search")}
            role="combobox" aria-expanded="true" aria-controls="quick-search-list" aria-activedescendant={results[sel] ? `qs-${results[sel].item.key}` : undefined}
            className="h-12 w-full bg-transparent text-sm outline-none placeholder:text-[var(--muted)]" />
          <kbd className="shrink-0 rounded bg-[var(--card-2)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted)]">Esc</kbd>
        </div>
        <ul id="quick-search-list" role="listbox" className="max-h-[50vh] overflow-y-auto p-1.5">
          {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-[var(--muted)]">{t("nv.noMatches")}</li>}
          {results.map(({ item, section }, i) => (
            <li key={item.key} id={`qs-${item.key}`} role="option" aria-selected={i === sel}>
              <button type="button" onClick={() => go(item)} onMouseMove={() => setSel(i)}
                className={clsx("flex w-full items-center gap-3 rounded-lg px-3 py-2 text-start text-sm", i === sel ? "bg-[var(--card-2)]" : "")}>
                <item.icon className="h-[18px] w-[18px] shrink-0 text-[var(--lime-text,var(--fg))]" aria-hidden="true" />
                <span className="flex-1 truncate font-medium">{item.label}</span>
                {section && <span className="shrink-0 text-xs text-[var(--muted)]">{section}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
