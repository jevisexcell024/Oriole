import type { LucideIcon } from "lucide-react";
import { clsx } from "clsx";

export type IconEffect = "pop" | "wiggle" | "ring" | "spin" | "nudge";

/** An icon that plays a short effect when the row or button around it (marked `group`) is hovered or focused.
 *  With `playKey`, the "ring" effect also plays again whenever that value changes (e.g. the unread count).
 *  The effects are plain CSS (see index.css) and switch off for people who prefer reduced motion. */
export function AnimatedIcon({ icon: Icon, effect = "pop", playKey, className }: { icon: LucideIcon; effect?: IconEffect; playKey?: string | number; className?: string }) {
  return (
    <span key={playKey} className={clsx("ai", `ai-${effect}`, effect === "ring" && playKey ? "ai-ring-now" : "")}>
      <Icon className={className ?? "h-[18px] w-[18px]"} aria-hidden="true" />
    </span>
  );
}
