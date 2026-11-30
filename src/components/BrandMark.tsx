import { useId, useState } from "react";

/**
 * The official Oriole logo mark — the lime rounded square with the black Oriole symbol, served from /oriole-app-icon.svg. Falls back to
 * an inline copy of the same mark if the file can't load, so the brand shows everywhere with no broken image.
 */
export function BrandMark({ className }: { className?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <OrioleMark className={className} />;
  return (
    <img
      src="/oriole-app-icon.svg"
      alt="Oriole"
      className={className}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * The full Oriole logo: the mark and the word "oriole" together, served from /oriole-logo.svg (drawn in black, with no background).
 * `tone="light"` turns it white for dark backgrounds.
 */
export function BrandLogo({ className, tone = "dark" }: { className?: string; tone?: "dark" | "light" }) {
  return (
    <img
      src="/oriole-logo.svg"
      alt="Oriole"
      className={`${className ?? ""}${tone === "light" ? " brightness-0 invert" : ""}`.trim()}
    />
  );
}

/** Inline copy of the official Oriole mark (the same drawing as /oriole-app-icon.svg). `useId` keeps the mask name unique per copy. */
export function OrioleMark({ className }: { className?: string }) {
  const mask = `oriole-mark-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 300 300" className={className} xmlns="http://www.w3.org/2000/svg" aria-label="Oriole">
      <rect width="300" height="300" rx="66" fill="#CDDC29" />
      <g transform="translate(150 150) scale(0.95) translate(-96.5 -105)">
        <mask id={mask} maskUnits="userSpaceOnUse" x="-30" y="12" width="252" height="190">
          <rect x="-30" y="12" width="252" height="190" fill="#fff" />
          <circle cx="146.07" cy="63.51" r="11" fill="#000" />
        </mask>
        <g mask={`url(#${mask})`}>
          <path d="M146.07 63.51 A62 62 0 0 1 108.63 166.40" fill="none" stroke="#111110" strokeWidth="46" strokeLinecap="round" />
          <path d="M53.93 146.49 A62 62 0 0 1 91.37 43.60" fill="none" stroke="#111110" strokeWidth="46" strokeLinecap="round" />
          <path d="M34.57 134.05 A14 14 0 0 1 12.66 136.14 A23 23 0 1 0 15.35 164.43 A14 14 0 0 1 37.27 162.35 A23 23 0 1 0 34.57 134.05 Z" fill="#111110" />
        </g>
        <circle cx="204" cy="56" r="16" fill="#111110" />
        <path transform="translate(81 86)" d="M0 0 L47 17.5 L27 27 L17.5 47 Z" fill="#111110" stroke="#111110" strokeWidth="5" strokeLinejoin="round" />
      </g>
    </svg>
  );
}
