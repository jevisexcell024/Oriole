import { useId, type ReactNode } from "react";
import { GraduationCap, BadgeCheck, Activity, FileText, type LucideIcon } from "lucide-react";
import { BrandMark, BrandLogo } from "@/components/BrandMark";
import { LanguageSwitcher } from "@/components/LanguageSwitcher";
import { useT } from "@/lib/i18n";

// The sign-in "window" shared by the staff page (/login) and the student page (/portal), so the two always look the same: a dark frosted page
// with a window on it. On the left, glossy lime-and-black shapes under a frosted pane, with the sign-in itself on a thick frosted-glass card;
// on the right, a pane of clear glass with the headline. Each page supplies only what goes on the card (its own words and steps).
// (Class names are written out in full on purpose: the stylesheet only contains classes that appear whole in the source.)

/** The look of the pieces the two pages put on the card, kept here so they stay the same. */
export const authField =
  "h-12 w-full rounded-xl border border-black/40 bg-white/45 px-4 text-sm text-[#111110] backdrop-blur-xl backdrop-saturate-150 placeholder:text-black/70 outline-none transition focus:border-black focus:bg-white/75 focus:ring-4 focus:ring-black/10";
export const authDarkButton =
  "flex h-14 w-full items-center justify-between gap-2 rounded-2xl bg-gradient-to-r from-[#0c0c0e] to-[#2b2b30] px-6 text-[15px] font-bold text-white transition hover:brightness-125 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:opacity-70";
export const authOutlineButton =
  "flex h-12 w-full items-center justify-center gap-2.5 rounded-2xl border border-black/40 bg-white/45 text-sm font-semibold text-[#111110] backdrop-blur-xl transition hover:bg-white/75 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black";
export const authTextButton = "font-semibold underline underline-offset-4 hover:text-black/70";
export const authErrorBox = "rounded-xl border border-rose-700/60 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800";
export const authNoteBox = "rounded-xl border border-black/30 bg-white/85 px-4 py-2.5 text-xs font-medium text-black/80";
export const authHeading = "text-[36px] font-bold leading-[1.05] tracking-tight xl:text-[48px]";
export const authSubtext = "mt-3 text-[15px] font-medium leading-relaxed text-black/85 xl:mt-4";

const pill =
  "inline-flex h-9 items-center gap-1.5 rounded-full border border-black/20 bg-white/70 px-4 text-xs font-semibold text-[#111110] backdrop-blur transition hover:bg-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111110]";
const languagePill = "[&_select]:h-9 [&_select]:rounded-full [&_select]:border-black/20 [&_select]:bg-white/70 [&_select]:pr-4";

type Audience = "staff" | "student";
type RailItem = { href: string; label: string; Icon: LucideIcon };

/** The quick links on the seam between the two sides: each page leaves out the link to itself. */
const RAIL: Record<Audience, RailItem[]> = {
  staff: [
    { href: "/portal", label: "Student portal", Icon: GraduationCap },
    { href: "/verify", label: "Verify a certificate", Icon: BadgeCheck },
    { href: "/status", label: "System status", Icon: Activity },
    { href: "/request-access", label: "Request access", Icon: FileText },
  ],
  student: [
    { href: "/verify", label: "Verify a certificate", Icon: BadgeCheck },
    { href: "/status", label: "System status", Icon: Activity },
  ],
};

export function AuthGlassLayout({ audience, headline, children }: { audience: Audience; headline?: string; children: ReactNode }) {
  const t = useT();
  const staff = audience === "staff";
  const hero = headline ?? t("auth.heroHeadline");
  return (
    <div className="force-light relative flex min-h-screen items-center justify-center overflow-hidden bg-[#5a7554] p-3 sm:p-5 lg:p-8">
      {/* soft flowing shapes in the same greens as the shapes on the card (drawn once, public/backgrounds/login-waves.jpg); object-cover fills any screen */}
      <img src="/backgrounds/login-waves.jpg" alt="" aria-hidden="true" decoding="async" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
      <div
        className="relative z-10 grid min-h-[calc(100vh-1.5rem)] w-full max-w-[1100px] overflow-hidden rounded-[28px] border border-white/45 sm:min-h-[calc(100vh-2.5rem)] lg:h-[min(760px,calc(100vh-4rem))] lg:min-h-[620px] lg:grid-cols-[6fr_5fr]"
        style={{ color: "#111110" }}
      >
        {/* ── Left: the frosted picture, with the sign-in on a thick frosted-glass card ── */}
        <section className="relative flex flex-col justify-center p-4 sm:p-8 lg:p-0">
          <FrostedShapes />
          <div className="relative z-10 flex flex-col overflow-hidden rounded-[34px] border-2 border-white bg-white/35 outline outline-1 outline-black/25 backdrop-blur-3xl backdrop-saturate-200 lg:absolute lg:inset-x-[8%] lg:inset-y-[6%]">
            {/* the milky sheen of frosted glass, brightest at the top left, and its fine grain */}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-white/35 via-white/5 to-transparent" aria-hidden="true" />
            <div className="pointer-events-none absolute inset-0 opacity-70 mix-blend-overlay" style={{ backgroundImage: FROST_GRAIN }} aria-hidden="true" />

            <div className="relative flex min-h-0 flex-1 flex-col overflow-y-auto p-6 [scrollbar-width:none] sm:p-8 xl:p-8 [&::-webkit-scrollbar]:hidden">
              <header className="flex flex-wrap items-center justify-between gap-3">
                <BrandLogo className="h-6 w-auto" />
                {/* on narrow screens the right-hand side is not shown, so its small controls live here */}
                <div className="flex flex-wrap items-center gap-2 lg:hidden">
                  {staff && <a href="/request-access" className={pill}>Request access</a>}
                  <LanguageSwitcher themed className={languagePill} />
                </div>
              </header>

              <div className="flex flex-1 flex-col justify-center py-3 xl:py-4">
                <div className="w-full max-w-md">{children}</div>
              </div>

              <footer className="flex items-center gap-1.5 text-[11px] font-medium text-black/80">
                <BrandMark className="h-3.5 w-3.5 rounded-[3px]" /> Secured by <span className="font-semibold text-black">JevisLab</span> · Oriole
              </footer>
            </div>
          </div>
          <Rail items={RAIL[audience]} />
        </section>

        {/* ── Right (wide screens): the headline, and the picture standing straight on the page (no panel colour behind it) ── */}
        <section className="relative hidden flex-col overflow-hidden bg-[#1c3320]/35 px-12 py-8 backdrop-blur-xl backdrop-saturate-150 lg:flex">
          <header className="relative flex flex-wrap items-center justify-end gap-2">
            {staff && <a href="/request-access" className={pill}>Request access</a>}
            <LanguageSwitcher themed className={languagePill} />
          </header>
          <h2 className="relative mt-6 max-w-sm pl-2 text-[32px] font-bold leading-[1.08] tracking-tight text-white xl:text-[38px]">{hero}</h2>
          <img src="/vector/back2.png" alt="" aria-hidden="true" loading="lazy" decoding="async" className="relative -mx-6 mt-2 min-h-0 flex-1 origin-bottom scale-[1.14] object-contain object-bottom" />
        </section>
      </div>
    </div>
  );
}

/** Fine white grain, as a tiny drawn picture, laid over the frosted surfaces so they read as frosted rather than just blurred. */
const FROST_GRAIN =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.7 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

/** The picture with a frosted pane laid over all of it (the glass card on top is frosted more thickly, so it still stands out). */
function FrostedShapes() {
  return (
    <>
      <Shapes />
      <div className="pointer-events-none absolute inset-0 bg-white/10 backdrop-blur-[2px]" aria-hidden="true" />
      <div className="pointer-events-none absolute inset-0 opacity-30 mix-blend-overlay" style={{ backgroundImage: FROST_GRAIN }} aria-hidden="true" />
    </>
  );
}

/** The slim rounded strip of round buttons on the seam between the two sides (wide screens only). */
function Rail({ items }: { items: RailItem[] }) {
  return (
    <nav
      aria-label="Quick links"
      className="absolute right-0 top-1/2 z-20 hidden -translate-y-1/2 translate-x-1/2 flex-col gap-3 rounded-[28px] border border-black/10 bg-[#e6e7e3] p-2.5 lg:flex"
    >
      {items.map(({ href, label, Icon }) => (
        <a
          key={href}
          href={href}
          title={label}
          aria-label={label}
          className="flex h-12 w-12 items-center justify-center rounded-full bg-[#d3d5cf] text-[#111110] transition hover:bg-[#111110] hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black"
        >
          <Icon className="h-5 w-5" />
        </a>
      ))}
    </nav>
  );
}

/**
 * Soft glossy shapes in the brand colours - lime, and black with a sheen - over a pale wash. Drawn, not a picture or a video, so it costs
 * nothing to load and is sharp on any screen. `useId` keeps the gradient names apart when the shapes appear twice on one page.
 */
function Shapes() {
  const uid = useId().replace(/:/g, "");
  const g = (name: string) => `${name}-${uid}`;
  return (
    <svg className="absolute inset-0 h-full w-full" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id={g("wash")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#cdd4c0" /><stop offset="1" stopColor="#9db08f" />
        </linearGradient>
        <linearGradient id={g("lime")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#86a47a" /><stop offset="0.45" stopColor="#46663f" /><stop offset="1" stopColor="#2a4326" />
        </linearGradient>
        <linearGradient id={g("ink")} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#55555b" /><stop offset="0.4" stopColor="#1a1a1d" /><stop offset="1" stopColor="#000" />
        </linearGradient>
        <radialGradient id={g("glow")} cx="0.45" cy="0.4" r="0.6">
          <stop offset="0" stopColor="#fff" stopOpacity="0.5" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <filter id={g("soft")}><feGaussianBlur stdDeviation="3" /></filter>
      </defs>
      <rect width="600" height="800" fill={`url(#${g("wash")})`} />
      <rect width="600" height="800" fill={`url(#${g("glow")})`} />
      {/* the big lime ribbon from the top */}
      <path d="M230 -30 C 340 30, 470 6, 560 -30 L 640 -30 L 640 430 C 560 340, 470 392, 436 306 C 402 220, 296 196, 244 106 C 220 64, 206 14, 230 -30 Z" fill={`url(#${g("lime")})`} />
      <path d="M262 -10 C 300 56, 392 104, 430 190" fill="none" stroke="#fff" strokeOpacity="0.6" strokeWidth="9" strokeLinecap="round" filter={`url(#${g("soft")})`} />
      {/* the black glossy shape from the lower left */}
      <path d="M-40 486 C 60 424, 176 452, 236 536 C 296 620, 258 706, 156 744 C 96 766, 20 780, -40 800 Z" fill={`url(#${g("ink")})`} />
      <path d="M-10 478 C 70 440, 160 462, 214 520" fill="none" stroke="#fff" strokeOpacity="0.4" strokeWidth="7" strokeLinecap="round" filter={`url(#${g("soft")})`} />
      {/* a smaller lime shape at the bottom */}
      <path d="M338 636 C 424 572, 528 606, 566 688 C 604 770, 524 830, 424 806 C 332 784, 276 700, 338 636 Z" fill={`url(#${g("lime")})`} opacity="0.92" />
      <path d="M368 640 C 410 610, 470 616, 506 650" fill="none" stroke="#fff" strokeOpacity="0.55" strokeWidth="6" strokeLinecap="round" filter={`url(#${g("soft")})`} />
    </svg>
  );
}
