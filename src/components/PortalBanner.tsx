import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { FOREST, SUNSHINE, CREAM, INK } from "@/lib/portalPalette";

/** Shadow for the banner: no downward offset, so it spreads evenly round the card. */
const BANNER_SHADOW = "0 0 40px rgba(25, 83, 43, 0.45)";

/** The student portal's big banner: forest green, a small chip, the headline in sunshine, one line of text, buttons, and
 *  the portal illustration on the right. Used at the top of the Dashboard and the Practice Tests page, so both look alike. */
export function PortalBanner({ chip, title, line, children }: { chip: string; title: string; line: string; children?: ReactNode }) {
  return (
    <section className="@container relative flex items-center overflow-hidden rounded-[28px] sm:min-h-[340px]" style={{ background: FOREST, boxShadow: BANNER_SHADOW }}>
      <div className="relative z-10 w-full px-7 py-7 sm:px-9 sm:py-9">
        <div className="max-w-[56%] max-sm:max-w-none">
          <span className="inline-block rounded-full px-3.5 py-1 text-sm font-semibold" style={{ background: "rgba(255, 202, 38, 0.18)", color: CREAM }}>{chip}</span>
          <h1 className="mt-2.5 truncate text-[34px] font-extrabold leading-tight tracking-tight sm:text-[40px]" style={{ color: SUNSHINE }}>{title}</h1>
          <p className="mt-1.5 text-[15px] font-medium" style={{ color: CREAM }}>{line}</p>
          {children && <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-3">{children}</div>}
        </div>
      </div>

      {/* Decorative and not needed to read the page: fetched at low priority, with its size given so nothing shifts when it lands. */}
      <img src="/student-portal.png" alt="" aria-hidden="true" width={439} height={568} decoding="async" fetchPriority="low"
        className="pointer-events-none absolute -bottom-3 right-5 hidden h-[108%] w-auto object-contain sm:block" />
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
