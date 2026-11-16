import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  Filter, Search, X, Download, Eye, Bookmark, BookmarkCheck, Share2, Star, History, BookOpenCheck, Loader2,
  BookOpen, NotebookPen, FileQuestion, Video, Music, ClipboardList, FlaskConical, GraduationCap, Newspaper,
  Presentation, Code2, FolderArchive, Link2, Library as LibraryIcon, ScrollText, ListTree, MoreHorizontal,
  ChevronRight, ChevronDown, ArrowRight,
} from "lucide-react";
import DOMPurify from "dompurify";
import { Shell } from "@/components/Shell";
import { Skeleton, EmptyState, ErrorBanner } from "@/components/ui";
import { BookCover } from "@/components/BookCover";
import { api } from "@/lib/api";
import { useExamLock } from "@/lib/examLock";
import { FOREST, CREAM, SUNSHINE, SHADOW } from "@/lib/portalPalette";
import type { Book, ResourceType, ResourceVersion } from "@shared/types";
import { RESOURCE_TYPES } from "@shared/types";
import { clsx } from "clsx";
import { ContentSkeleton } from "@/components/Skeletons";

const LIME = "var(--color-brand-500)";
// Lime as text/icon colour: deeper olive in light mode (see --lime-text in index.css).
const LIME_TEXT = "var(--lime-text)";

const TYPE_ICON: Record<ResourceType, typeof BookOpen> = {
  "Textbook": BookOpen, "Lecture Notes": NotebookPen, "Past Questions": FileQuestion, "Video": Video, "Audio": Music,
  "Assignment Guide": ClipboardList, "Lab Manual": FlaskConical, "Research Paper": GraduationCap, "Journal": Newspaper,
  "Presentation": Presentation, "Source Code": Code2, "ZIP Resources": FolderArchive, "External Link": Link2,
  "eBook": LibraryIcon, "Policy Document": ScrollText, "Course Outline": ListTree, "Other": MoreHorizontal,
};

function fmtBytes(n?: number | null) {
  if (!n) return null;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
function isNew(createdAt: string) { return Date.now() - new Date(createdAt).getTime() < 7 * 24 * 3600_000; }
function isUpdated(book: Book) { return book.version > 1 && !!book.updatedAt && Date.now() - new Date(book.updatedAt).getTime() < 7 * 24 * 3600_000; }

/** Which file types Oriole can actually render inside the app, using what's
 *  already available (native browser PDF/image/audio/video rendering, plus
 *  `mammoth` — already a client dependency, see src/lib/importTable.ts —
 *  for DOCX→HTML). Anything else (PPTX/XLSX/ZIP/source code/etc.) stays
 *  download-only rather than faking a preview that can't actually render. */
type ReadableKind = "pdf" | "docx" | "image" | "audio" | "video";
function readableKind(book: Book): ReadableKind | null {
  if (!book.fileName) return null;
  switch (book.fileMime) {
    case "application/pdf": return "pdf";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": return "docx";
    case "image/jpeg": case "image/png": case "image/webp": return "image";
    case "audio/mpeg": case "audio/mp3": return "audio";
    case "video/mp4": return "video";
    default: return null;
  }
}

interface Progress { currentPage: number; }
interface Item { book: Book; progress: Progress | null; bookmarked: boolean; avgRating: number; ratingCount: number; bookmarkCount: number; }

function pct(book: Book, progress: Progress | null) {
  if (!progress || book.totalPages <= 0) return 0;
  return Math.round((progress.currentPage / book.totalPages) * 100);
}
function pagesLeft(book: Book, progress: Progress | null) {
  return Math.max(0, book.totalPages - (progress?.currentPage ?? 0));
}

// ── The page: a search bar, shelves of resources on the left, and what is yours on the right ──────────────────────────

const CARD = { background: "var(--card)", border: "1px solid var(--border)", boxShadow: SHADOW } as const;
const SORT_LABEL: Record<string, string> = { newest: "Newest", popular: "Most popular", downloads: "Most downloaded", rating: "Top rated" };

/** Five small stars, filled to the average rating, then the number. */
function Stars({ value, count }: { value: number; count: number }) {
  if (!count) return <span className="text-[11px]" style={{ color: "var(--muted)" }}>No ratings yet</span>;
  const filled = Math.round(value);
  return (
    <span className="inline-flex items-center gap-1">
      <span className="inline-flex" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((i) => <Star key={i} className="h-3 w-3" style={{ color: i <= filled ? SUNSHINE : "var(--border-strong)", fill: i <= filled ? SUNSHINE : "transparent" }} />)}
      </span>
      <span className="text-[11px] font-bold" style={{ color: "var(--fg)" }}>{value.toFixed(1)}</span>
      <span className="sr-only">out of 5 from {count} rating{count === 1 ? "" : "s"}</span>
    </span>
  );
}

/** A cover with its title and author under it, as one clickable tile. (A div, not a button: the cover has its own Read button.) */
function CoverTile({ it, width, rating, onOpen }: { it: Item; width: number; rating?: boolean; onOpen: () => void }) {
  const { book } = it;
  const key = (e: KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen(); } };
  return (
    <div role="button" tabIndex={0} onClick={onOpen} onKeyDown={key} className="group shrink-0 cursor-pointer text-start outline-none focus-visible:ring-2 focus-visible:ring-[var(--forest)]" style={{ width }}>
      <BookCover title={book.title} coverImage={book.coverImage} progressPercent={it.progress ? pct(book, it.progress) : null} onRead={onOpen} />
      <p className="mt-2 line-clamp-2 text-[13px] font-bold leading-snug" style={{ color: "var(--fg)" }}>{book.title}</p>
      <p className="truncate text-[11px]" style={{ color: "var(--muted)" }}>{book.author || book.course || book.resourceType}</p>
      {rating && <div className="mt-1"><Stars value={it.avgRating} count={it.ratingCount} /></div>}
    </div>
  );
}

/** A card with a row of covers that scrolls sideways; the round button at the right edge moves along it. */
function Shelf({ title, onViewAll, children }: { title: string; onViewAll?: () => void; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  return (
    <section className="rounded-[24px] p-5" style={CARD}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[17px] font-extrabold" style={{ color: "var(--fg)" }}>{title}</h2>
        {onViewAll && <button onClick={onViewAll} className="inline-flex items-center gap-1 text-[12px] font-bold hover:opacity-70" style={{ color: "var(--fg)" }}>View all <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></button>}
      </div>
      <div className="relative mt-4">
        <div ref={row} className="scrollbar-none flex gap-4 overflow-x-auto scroll-smooth pb-1 pr-12">{children}</div>
        <button onClick={() => row.current?.scrollBy({ left: Math.max(240, row.current.clientWidth * 0.8), behavior: "smooth" })} aria-label={`Scroll ${title}`}
          className="absolute right-0 top-[34%] flex h-9 w-9 items-center justify-center rounded-full transition-opacity hover:opacity-90" style={{ background: FOREST, color: CREAM }}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}

function SideCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-[24px] p-5" style={CARD}>
      <h2 className="text-[17px] font-extrabold" style={{ color: "var(--fg)" }}>{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function Library() {
  const examLocked = useExamLock();
  const [items, setItems] = useState<Item[] | null>(null);   // what the current search / category / sort gives
  const [all, setAll] = useState<Item[] | null>(null);       // everything the student can see: feeds the shelves and the counts
  const [error, setError] = useState<string | null>(null);
  const [type, setType] = useState<ResourceType | "All">("All");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"newest" | "popular" | "downloads" | "rating">("newest");
  const [active, setActive] = useState<Item | null>(null);
  const results = useRef<HTMLElement>(null);

  const loadAll = () => { api.get<{ items: Item[] }>("/books").then((d) => setAll(d.items)).catch(() => {}); };
  useEffect(() => { loadAll(); }, []);

  const load = () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (type !== "All") params.set("type", type);
    if (sort !== "newest") params.set("sort", sort);
    api.get<{ items: Item[] }>(`/books?${params.toString()}`).then((d) => setItems(d.items)).catch((e) => setError(e.message));
  };
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [q, type, sort]);
  const changed = () => { load(); loadAll(); };
  const showResults = () => results.current?.scrollIntoView({ behavior: "smooth", block: "start" });

  // How many resources there are in each category, for the drop-down.
  const counts = useMemo(() => {
    const byType: Partial<Record<ResourceType, number>> = {};
    for (const it of all ?? []) byType[it.book.resourceType] = (byType[it.book.resourceType] ?? 0) + 1;
    return byType;
  }, [all]);
  const categories = useMemo(
    () => (RESOURCE_TYPES as readonly ResourceType[]).filter((rt) => (counts[rt] ?? 0) > 0 || rt === type).sort((a, b) => (counts[b] ?? 0) - (counts[a] ?? 0)),
    [counts, type],
  );

  const shelves = useMemo(() => {
    const list = all ?? [];
    const by = (f: (it: Item) => number) => [...list].sort((a, b) => f(b) - f(a));
    return {
      trending: by((it) => it.book.viewCount + it.book.downloadCount).slice(0, 10),
      newest: by((it) => new Date(it.book.createdAt).getTime()).slice(0, 10),
      continueReading: list.filter((it) => it.progress && it.progress.currentPage > 0 && it.progress.currentPage < it.book.totalPages).slice(0, 6),
      favourites: list.filter((it) => it.bookmarked).slice(0, 8),
      topRated: by((it) => it.avgRating).filter((it) => it.ratingCount > 0).slice(0, 4),
    };
  }, [all]);

  if (examLocked) {
    return (
      <Shell>
        <div className="fade-in">
          <EmptyState className="mt-6" icon={X} title="Unavailable right now"
            hint="The library is disabled while you have an exam in progress. It'll be back once you submit." />
        </div>
      </Shell>
    );
  }

  const filtered = q.trim() !== "" || type !== "All";
  const empty = "text-[13px]";

  return (
    <Shell>
      <div className="fade-in space-y-5">
        {error && <ErrorBanner>{error}</ErrorBanner>}

        {/* Search: words, a category, and the button */}
        <form onSubmit={(e) => { e.preventDefault(); load(); showResults(); }} className="flex flex-wrap items-center gap-2 rounded-[28px] p-2 pl-5 sm:flex-nowrap sm:rounded-full" style={CARD} role="search">
          <Search className="h-[18px] w-[18px] shrink-0" style={{ color: "var(--muted)" }} aria-hidden="true" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by title, author, course or tag"
            className="h-10 min-w-[200px] flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--muted)]" style={{ color: "var(--fg)" }} aria-label="Search the library" />
          <span className="hidden h-6 w-px sm:block" style={{ background: "var(--border-strong)" }} aria-hidden="true" />
          <label className="relative inline-flex items-center">
            <span className="sr-only">Category</span>
            <select value={type} onChange={(e) => setType(e.target.value as ResourceType | "All")} className="h-10 cursor-pointer appearance-none bg-transparent pl-2 pr-8 text-sm font-semibold outline-none" style={{ color: "var(--fg)" }}>
              <option value="All">All categories{all ? ` (${all.length})` : ""}</option>
              {categories.map((rt) => <option key={rt} value={rt}>{rt} ({counts[rt] ?? 0})</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-4 w-4" style={{ color: "var(--muted)" }} aria-hidden="true" />
          </label>
          <button type="submit" className="btn btn-primary h-10 rounded-full px-7 !shadow-none">Search</button>
        </form>

        {!items && !error && (
          <div className="grid grid-cols-1 gap-5 min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
            <div className="space-y-5">
              <Skeleton className="h-[330px] w-full rounded-[24px]" />
              <Skeleton className="h-[250px] w-full rounded-[24px]" />
            </div>
            <div className="space-y-5">
              <Skeleton className="h-[260px] w-full rounded-[24px]" />
              <Skeleton className="h-[200px] w-full rounded-[24px]" />
            </div>
          </div>
        )}

        {items && (
          <div className="grid grid-cols-1 gap-5 min-[1200px]:grid-cols-[minmax(0,1fr)_340px]">
            <div className="min-w-0 space-y-5">
              {/* Trending and newly added shelves */}
              {all && all.length > 0 && !filtered && (
                <>
                  <Shelf title="Trending Resources" onViewAll={() => { setSort("popular"); showResults(); }}>
                    {shelves.trending.map((it) => <CoverTile key={it.book.id} it={it} width={132} rating onOpen={() => setActive(it)} />)}
                  </Shelf>
                  <Shelf title="Newly Added" onViewAll={() => { setSort("newest"); showResults(); }}>
                    {shelves.newest.map((it) => <CoverTile key={it.book.id} it={it} width={104} onOpen={() => setActive(it)} />)}
                  </Shelf>
                </>
              )}

              {/* Everything, or the search results */}
              <section ref={results} className="scroll-mt-4 rounded-[24px] p-5" style={CARD}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-[17px] font-extrabold" style={{ color: "var(--fg)" }}>
                    {filtered ? `Results${q.trim() ? ` for “${q.trim()}”` : ""}${type !== "All" ? ` in ${type}` : ""}` : "All Resources"}
                    <span className="ml-2 text-[12px] font-semibold" style={{ color: "var(--muted)" }}>{items.length}</span>
                  </h2>
                  <div className="flex items-center gap-2">
                    {filtered && <button onClick={() => { setQ(""); setType("All"); }} className="inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] font-semibold hover:bg-[var(--card-2)]" style={{ borderColor: "var(--border-strong)", color: "var(--fg)" }}>Clear <X className="h-3.5 w-3.5" aria-hidden="true" /></button>}
                    <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort"
                      className="rounded-full border px-3 py-1.5 text-[12px] font-semibold outline-none" style={{ background: "var(--card)", borderColor: "var(--border-strong)", color: "var(--fg)" }}>
                      {Object.entries(SORT_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                    </select>
                  </div>
                </div>
                {items.length === 0 ? (
                  <EmptyState className="mt-6" icon={Filter} title="No resources found" hint="Try a different search or category." />
                ) : (
                  <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-4">
                    {items.map((it) => <ResourceCard key={it.book.id} item={it} onOpen={() => setActive(it)} onChanged={changed} />)}
                  </div>
                )}
              </section>
            </div>

            {/* What is yours */}
            <aside className="min-w-0 space-y-5">
              <SideCard title="Continue Reading">
                {shelves.continueReading.length === 0 ? (
                  <p className={empty} style={{ color: "var(--muted)" }}>Nothing in progress yet. Open a resource and it will wait for you here.</p>
                ) : (
                  <ul className="space-y-3">
                    {shelves.continueReading.slice(0, 4).map((it) => (
                      <li key={it.book.id}>
                        <button onClick={() => setActive(it)} className="flex w-full items-center gap-3 rounded-2xl p-2 text-start transition-colors hover:bg-[var(--card-2)]">
                          <BookCover variant="mini" title={it.book.title} coverImage={it.book.coverImage} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-bold" style={{ color: "var(--fg)" }}>{it.book.title}</span>
                            <span className="block truncate text-[11px]" style={{ color: "var(--muted)" }}>{it.book.author || it.book.course}</span>
                            <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full" style={{ background: "var(--card-2)" }}>
                              <span className="block h-full rounded-full" style={{ width: `${pct(it.book, it.progress)}%`, background: FOREST }} />
                            </span>
                            <span className="mt-1 block text-[10px]" style={{ color: "var(--muted)" }}>{pct(it.book, it.progress)}% · {pagesLeft(it.book, it.progress)} pages left</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </SideCard>

              <SideCard title="Favourites">
                {shelves.favourites.length === 0 ? (
                  <p className={empty} style={{ color: "var(--muted)" }}>Bookmark a resource and it will be kept here.</p>
                ) : (
                  <div className="grid grid-cols-4 gap-3">
                    {shelves.favourites.map((it) => (
                      // A div, not a button: the cover has its own Read button when hovered, and a button can't sit inside a button.
                      <div key={it.book.id} role="button" tabIndex={0} onClick={() => setActive(it)} title={it.book.title}
                        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setActive(it); } }}
                        className="min-w-0 cursor-pointer text-start outline-none focus-visible:ring-2 focus-visible:ring-[var(--forest)]">
                        <BookCover title={it.book.title} coverImage={it.book.coverImage} onRead={() => setActive(it)} />
                        <span className="mt-1.5 block truncate text-[11px] font-semibold" style={{ color: "var(--fg)" }}>{it.book.title}</span>
                      </div>
                    ))}
                  </div>
                )}
              </SideCard>

              {shelves.topRated.length > 0 && (
                <SideCard title="Top Rated">
                  <ul className="space-y-3">
                    {shelves.topRated.map((it) => (
                      <li key={it.book.id}>
                        <button onClick={() => setActive(it)} className="flex w-full items-center gap-3 rounded-2xl p-2 text-start transition-colors hover:bg-[var(--card-2)]">
                          <BookCover variant="mini" title={it.book.title} coverImage={it.book.coverImage} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[13px] font-bold" style={{ color: "var(--fg)" }}>{it.book.title}</span>
                            <span className="block truncate text-[11px]" style={{ color: "var(--muted)" }}>{it.book.author || it.book.course}</span>
                            <span className="mt-1 block"><Stars value={it.avgRating} count={it.ratingCount} /></span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </SideCard>
              )}
            </aside>
          </div>
        )}
      </div>

      {active && (
        <ResourceDetailModal item={active} onClose={() => setActive(null)} onChanged={changed} />
      )}
    </Shell>
  );
}

function ResourceCard({ item, onOpen, onChanged }: { item: Item; onOpen: () => void; onChanged: () => void }) {
  const { book } = item;
  const Icon = TYPE_ICON[book.resourceType] ?? MoreHorizontal;
  const [bookmarked, setBookmarked] = useState(item.bookmarked);
  const [busy, setBusy] = useState(false);

  const toggleBookmark = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setBusy(true);
    try {
      if (bookmarked) await api.del(`/books/${book.id}/bookmark`); else await api.post(`/books/${book.id}/bookmark`);
      setBookmarked(!bookmarked);
      onChanged();
    } finally { setBusy(false); }
  };
  const share = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(`${window.location.origin}/library?resource=${book.id}`).catch(() => {});
  };

  return (
    <div className="group cursor-pointer" onClick={onOpen}>
      <div className="relative">
        <BookCover title={book.title} coverImage={book.coverImage} progressPercent={item.progress ? pct(book, item.progress) : null} onRead={onOpen} />
        <div className="absolute left-1.5 top-1.5 flex gap-1">
          {isNew(book.createdAt) && <span className="rounded-full px-1.5 py-0.5 text-[9px] font-bold text-[var(--brand-ink)]" style={{ background: LIME }}>NEW</span>}
          {isUpdated(book) && <span className="rounded-full bg-cyan-400 px-1.5 py-0.5 text-[9px] font-bold text-[var(--brand-ink)]">UPDATED</span>}
        </div>
        <button onClick={toggleBookmark} disabled={busy}
          className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-[var(--muted)] opacity-0 transition group-hover:opacity-100 hover:text-[var(--fg)]">
          {bookmarked ? <BookmarkCheck className="h-3.5 w-3.5" style={{ color: LIME_TEXT }} /> : <Bookmark className="h-3.5 w-3.5" />}
        </button>
      </div>
      <div className="mt-2 flex items-center gap-1">
        <Icon className="h-3 w-3 shrink-0 text-[var(--muted)]" />
        <p className="truncate text-xs font-semibold text-[var(--fg)]">{book.title}</p>
      </div>
      <p className="truncate text-[11px] text-[var(--muted)]">{book.course || book.instructor || book.author}</p>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-[var(--muted)]">
        {book.totalPages > 0 && <span>{book.totalPages}p</span>}
        {fmtBytes(book.fileSize) && <span>{fmtBytes(book.fileSize)}</span>}
        <span className="inline-flex items-center gap-0.5"><Eye className="h-2.5 w-2.5" /> {book.viewCount}</span>
        <span className="inline-flex items-center gap-0.5"><Download className="h-2.5 w-2.5" /> {book.downloadCount}</span>
        {item.ratingCount > 0 && <span className="inline-flex items-center gap-0.5"><Star className="h-2.5 w-2.5 fill-current" style={{ color: LIME_TEXT }} /> {item.avgRating}</span>}
        <button onClick={share} className="ml-auto text-[var(--muted)] hover:text-[var(--muted)]"><Share2 className="h-2.5 w-2.5" /></button>
      </div>
    </div>
  );
}

interface DetailResponse {
  book: Book; progress: Progress | null; bookmarked: boolean; myRating: { score: number } | null;
  avgRating: number; ratingCount: number; bookmarkCount: number; relatedResources: Book[];
}

function ResourceDetailModal({ item, onClose, onChanged }: { item: Item; onClose: () => void; onChanged: () => void }) {
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [page, setPage] = useState(item.progress?.currentPage ?? 0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [myScore, setMyScore] = useState(0);
  const [versions, setVersions] = useState<ResourceVersion[] | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [reading, setReading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadErr, setDownloadErr] = useState<string | null>(null);

  useEffect(() => {
    api.get<DetailResponse>(`/books/${item.book.id}`).then((d) => { setDetail(d); setMyScore(d.myRating?.score ?? 0); }).catch(() => {});
    api.post(`/books/${item.book.id}/view`).catch(() => {});
  }, [item.book.id]);

  const book = detail?.book ?? item.book;

  const saveProgress = async () => {
    setBusy(true); setErr(null);
    try { await api.post(`/books/${book.id}/progress`, { currentPage: page }); onChanged(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const toggleBookmark = async () => {
    if (!detail) return;
    if (detail.bookmarked) await api.del(`/books/${book.id}/bookmark`); else await api.post(`/books/${book.id}/bookmark`);
    setDetail({ ...detail, bookmarked: !detail.bookmarked, bookmarkCount: detail.bookmarkCount + (detail.bookmarked ? -1 : 1) });
    onChanged();
  };

  const rate = async (score: number) => {
    setMyScore(score);
    const res = await api.post<{ avg: number; count: number }>(`/books/${book.id}/rating`, { score });
    setDetail((d) => d ? { ...d, avgRating: res.avg, ratingCount: res.count } : d);
  };

  const toggleVersions = () => {
    setShowVersions((v) => !v);
    if (!versions) api.get<{ versions: ResourceVersion[] }>(`/admin/books/${book.id}/versions`).then((d) => setVersions(d.versions)).catch(() => setVersions([]));
  };

  // Deliberately not a plain <a href download> — when the server rejects the
  // request (download limit reached, permission revoked, session expired),
  // the browser would otherwise just display the raw JSON error as if it
  // were the downloaded file, with no indication anything went wrong.
  const downloadResource = async () => {
    setDownloading(true); setDownloadErr(null);
    try {
      const res = await fetch(`/api/books/${book.id}/download`, { credentials: "include" });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error ?? `Download failed (${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = book.fileName ?? book.title;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      onChanged();
    } catch (e) {
      setDownloadErr((e as Error).message);
    } finally {
      setDownloading(false);
    }
  };

  const kind = readableKind(book);
  const canPreview = book.canPreview !== false;
  const canDownload = book.canDownload !== false;

  if (reading && kind) {
    return <ResourceReaderOverlay book={book} kind={kind} onClose={() => setReading(false)} />;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/60 p-4">
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-lg rounded-2xl p-6" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
        <div className="flex items-start justify-between">
          <div className="flex items-start gap-4">
            <div className="w-20 shrink-0"><BookCover title={book.title} coverImage={book.coverImage} /></div>
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-bold text-[var(--fg)]">{book.title}</h3>
              <p className="text-xs text-[var(--muted)]">{book.author} · {book.resourceType}</p>
              {book.instructor && <p className="mt-0.5 text-xs text-[var(--muted)]">Instructor: {book.instructor}</p>}
              {(book.course || book.departmentName) && <p className="text-xs text-[var(--muted)]">{[book.courseCode, book.course, book.departmentName].filter(Boolean).join(" · ")}</p>}
              <div className="mt-1.5 flex items-center gap-3 text-[11px] text-[var(--muted)]">
                <span className="inline-flex items-center gap-1"><Eye className="h-3 w-3" /> {book.viewCount}</span>
                <span className="inline-flex items-center gap-1"><Download className="h-3 w-3" /> {book.downloadCount}</span>
                <span>v{book.version}</span>
              </div>
            </div>
          </div>
          <button onClick={onClose} className="text-[var(--muted)] hover:text-[var(--fg)]"><X className="h-4 w-4" /></button>
        </div>

        {book.description && <p className="mt-3 text-xs leading-relaxed text-[var(--muted)]">{book.description}</p>}

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {kind && canPreview && (
            <button onClick={() => setReading(true)} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold text-[var(--brand-ink)]" style={{ background: LIME }}>
              <BookOpenCheck className="h-3.5 w-3.5" /> Read online
            </button>
          )}
          {book.fileName && canDownload && (
            <button onClick={downloadResource} disabled={downloading} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--muted)] disabled:opacity-60" style={{ background: "var(--card-2)" }}>
              {downloading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />} Download
            </button>
          )}
          {book.externalUrl && (
            <a href={book.externalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--muted)]" style={{ background: "var(--card-2)" }}>
              External link
            </a>
          )}
          <button onClick={toggleBookmark} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--muted)]" style={{ background: "var(--card-2)" }}>
            {detail?.bookmarked ? <BookmarkCheck className="h-3.5 w-3.5" style={{ color: LIME_TEXT }} /> : <Bookmark className="h-3.5 w-3.5" />} {detail?.bookmarkCount ?? item.bookmarkCount}
          </button>
          <button onClick={toggleVersions} className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--muted)]" style={{ background: "var(--card-2)" }}>
            <History className="h-3.5 w-3.5" /> v{book.version}
          </button>
        </div>

        {downloadErr && <p className="mt-2 text-xs text-rose-400">{downloadErr}</p>}

        {showVersions && (
          <div className="mt-2 rounded-lg border border-[var(--border)] p-2">
            {versions === null ? <p className="text-[11px] text-[var(--muted)]">Loading…</p>
              : versions.length === 0 ? <p className="text-[11px] text-[var(--muted)]">No prior versions.</p>
              : versions.map((v) => <p key={v.id} className="py-0.5 text-[11px] text-[var(--muted)]">v{v.version} · {new Date(v.createdAt).toLocaleDateString()}</p>)}
          </div>
        )}

        {book.totalPages > 0 && (
          <div className="mt-4">
            <label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
              Current page (of {book.totalPages})
            </label>
            <div className="flex items-center gap-2">
              <input type="number" min={0} max={book.totalPages} value={page}
                onChange={(e) => setPage(Math.max(0, Math.min(book.totalPages, Number(e.target.value))))}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--card-2)] px-3 py-2 text-sm text-[var(--fg)] outline-none focus:border-[oklch(0.86_0.18_112)]" />
              <button onClick={saveProgress} disabled={busy} className="shrink-0 rounded-lg px-3.5 py-2 text-xs font-bold text-[var(--brand-ink)] disabled:opacity-60" style={{ background: LIME }}>
                {busy ? "Saving…" : "Save"}
              </button>
            </div>
            {err && <p className="mt-2 text-xs text-rose-400">{err}</p>}
          </div>
        )}

        <div className="mt-4">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Rate this resource</p>
          <div className="flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => rate(n)}>
                <Star className={clsx("h-4 w-4", n <= myScore ? "fill-current" : "text-[var(--muted)]")} style={n <= myScore ? { color: LIME_TEXT } : undefined} />
              </button>
            ))}
            {detail && detail.ratingCount > 0 && <span className="ml-2 text-[11px] text-[var(--muted)]">{detail.avgRating} avg · {detail.ratingCount} rating{detail.ratingCount === 1 ? "" : "s"}</span>}
          </div>
        </div>

        {detail && detail.relatedResources.length > 0 && (
          <div className="mt-4">
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">Related resources</p>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {detail.relatedResources.map((r) => (
                <div key={r.id} className="w-16 shrink-0"><BookCover title={r.title} coverImage={r.coverImage} /></div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** Full-screen in-app reader. PDF/image/audio/video render natively via the
 *  browser; DOCX is converted client-side with `mammoth` (already a
 *  dependency, same pattern as src/lib/importTable.ts) since browsers can't
 *  render Word documents natively. Served via GET /books/:id/read, which is
 *  gated by `canPreview` — separate from the canDownload/downloadLimit/
 *  watermark checks on the download endpoint, since reading in-app isn't a
 *  download. */
function ResourceReaderOverlay({ book, kind, onClose }: { book: Book; kind: ReadableKind; onClose: () => void }) {
  const readUrl = `/api/books/${book.id}/read`;
  const [docxHtml, setDocxHtml] = useState<string | null>(null);
  const [docxError, setDocxError] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== "docx") return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(readUrl, { credentials: "include" });
        if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Couldn't load this document.");
        const arrayBuffer = await res.arrayBuffer();
        const mod = await import("mammoth");
        const mammoth = (mod as { default?: unknown }).default ?? mod;
        const { value: html } = await (mammoth as { convertToHtml: (i: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> }).convertToHtml({ arrayBuffer });
        if (!cancelled) setDocxHtml(DOMPurify.sanitize(html));
      } catch (e) {
        if (!cancelled) setDocxError((e as Error).message);
      }
    })();
    return () => { cancelled = true; };
  }, [kind, readUrl]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-[var(--bg)]">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] px-4 py-3">
        <p className="truncate text-sm font-semibold text-[var(--fg)]">{book.title}</p>
        <button onClick={onClose} className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-[var(--muted)] hover:bg-[var(--card-2)]">
          <X className="h-3.5 w-3.5" /> Close
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {kind === "pdf" && <iframe src={readUrl} title={book.title} className="h-full w-full border-0" />}
        {kind === "image" && (
          <div className="flex h-full w-full items-center justify-center p-4">
            <img src={readUrl} alt={book.title} className="max-h-full max-w-full object-contain" />
          </div>
        )}
        {kind === "audio" && (
          <div className="flex h-full w-full items-center justify-center p-4">
            <audio src={readUrl} controls autoPlay={false} className="w-full max-w-md" />
          </div>
        )}
        {kind === "video" && (
          <div className="flex h-full w-full items-center justify-center bg-black p-4">
            <video src={readUrl} controls className="max-h-full max-w-full" />
          </div>
        )}
        {kind === "docx" && (
          <div className="mx-auto max-w-3xl px-6 py-8">
            {docxError ? (
              <p className="text-sm text-rose-400">{docxError}</p>
            ) : docxHtml === null ? (
              <ContentSkeleton variant="lines" />
            ) : (
              <>
                <style>{`
                  .docx-reader { font-size: 14px; line-height: 1.7; color: var(--fg); }
                  .docx-reader h1, .docx-reader h2, .docx-reader h3 { font-weight: 700; color: var(--fg); margin: 1.2em 0 0.5em; }
                  .docx-reader h1 { font-size: 1.5em; } .docx-reader h2 { font-size: 1.3em; } .docx-reader h3 { font-size: 1.1em; }
                  .docx-reader p { margin: 0.75em 0; }
                  .docx-reader ul, .docx-reader ol { margin: 0.75em 0; padding-left: 1.5em; }
                  .docx-reader ul { list-style: disc; } .docx-reader ol { list-style: decimal; }
                  .docx-reader table { border-collapse: collapse; margin: 1em 0; }
                  .docx-reader td, .docx-reader th { border: 1px solid var(--border); padding: 6px 10px; }
                  .docx-reader img { max-width: 100%; }
                `}</style>
                <div className="docx-reader" dangerouslySetInnerHTML={{ __html: docxHtml }} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
