import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { FOREST, SUNSHINE, CREAM, INK } from "@/lib/portalPalette";
import { BANNER_SLIDES } from "@/lib/illustrations";

/** Shadow for the banner: no downward offset, so it spreads evenly round the card. */
const BANNER_SHADOW = "0 0 40px rgba(25, 83, 43, 0.45)";

/** The pictures across the whole width of the banner: one row of them, each as tall as the card (so none is cropped), drifting
 *  slowly to the left on their own. There are no arrows or dots: it is only decoration. The row holds the set twice so the loop
 *  is seamless (see .banner-marquee in index.css). With "reduce motion" switched on it stands still. */
function BannerStrip() {
  const [rest, setRest] = useState(false);   // only the first few pictures load at once; the rest follow a moment later
  useEffect(() => { const t = window.setTimeout(() => setRest(true), 1200); return () => window.clearTimeout(t); }, []);

  const tiles = (copy: number) => BANNER_SLIDES.map((src, n) => (
    <div key={`${copy}-${n}`} className="h-full shrink-0" style={{ aspectRatio: "1 / 1" }}>
      {(rest || (copy === 0 && n < 4)) && <img src={src} alt="" width={520} height={520} decoding="async" fetchPriority={n === 0 ? "auto" : "low"} className="h-full w-full object-contain" />}
    </div>
  ));
  return (
    <div className="pointer-events-none absolute inset-0 hidden overflow-hidden sm:block" aria-hidden="true">
      <div className="banner-marquee flex h-full w-max">{tiles(0)}{tiles(1)}</div>
    </div>
  );
}

/** The student portal's big banner: forest green, a small chip, the headline in sunshine, one line of text and buttons, over a
 *  drifting row of illustrations that runs the full width of the card. A green fade on the left keeps the writing easy to read.
 *  Used at the top of the Dashboard and the Practice Tests page, so both look alike. */
export function PortalBanner({ chip, title, line, children }: { chip: string; title: string; line: string; children?: ReactNode }) {
  return (
    <section className="@container relative flex items-center overflow-hidden rounded-[28px] sm:min-h-[340px]" style={{ background: FOREST, boxShadow: BANNER_SHADOW }}>
      <BannerStrip />
      <div className="pointer-events-none absolute inset-0 hidden sm:block" aria-hidden="true"
        style={{ background: `linear-gradient(90deg, ${FOREST} 0%, ${FOREST} 26%, rgba(25,83,43,0.88) 38%, rgba(25,83,43,0.4) 52%, rgba(25,83,43,0) 66%)` }} />
      <div className="relative z-10 w-full px-7 py-7 sm:px-9 sm:py-9">
        <div className="max-sm:max-w-none sm:max-w-[46%]">
          <span className="inline-block rounded-full px-3.5 py-1 text-sm font-semibold" style={{ background: "rgba(255, 202, 38, 0.18)", color: CREAM }}>{chip}</span>
          <h1 className="mt-2.5 truncate text-[34px] font-extrabold leading-tight tracking-tight sm:text-[40px]" style={{ color: SUNSHINE }}>{title}</h1>
          <p className="mt-1.5 text-[15px] font-medium" style={{ color: CREAM }}>{line}</p>
          {children && <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">{children}</div>}
        </div>
      </div>
    </section>
  );
}

/** The banner's main button: sunshine yellow with dark text. A link when given `to`, otherwise a button. */
export function BannerButton({ to, onClick, disabled, children }: { to?: string; onClick?: () => void; disabled?: boolean; children: ReactNode }) {
  const cls = "inline-flex h-11 items-center gap-2 rounded-full px-6 text-sm font-bold transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";
  const style = { background: SUNSHINE, color: INK };
  return to
    ? <Link to={to} className={cls} style={style}>{children} <ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
    : <button type="button" onClick={onClick} disabled={disabled} className={cls} style={style}>{children}</button>;
}

/** A quieter link beside the main button, in cream. */
export function BannerLink({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="text-[13px] font-bold underline-offset-4 hover:underline" style={{ color: CREAM }}>{children}</Link>;
}
