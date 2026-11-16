import { ResponsiveContainer, AreaChart, Area, CartesianGrid, XAxis, YAxis, Tooltip } from "recharts";
import { areaLook, isDense } from "@/lib/chartStyle";

/** The dashboard's "Hours Activity" chart. Lives in its own file so the charting library is loaded after the rest
 *  of the dashboard has already appeared. `dark` is for sitting on the black card: lime text and lines, a dark tooltip. */
export function HoursChart({ data, color, dark, unit = "Hrs" }: { data: { day: string; hours: number }[]; color: string; dark?: boolean; unit?: string }) {
  // On black, small text is the lime lightened towards white (fading it into the black makes it a dull, hard-to-read olive).
  const tick = dark ? "color-mix(in oklch, var(--color-brand-500) 55%, white)" : "var(--muted)";
  const grid = dark ? "color-mix(in oklch, var(--color-brand-500) 28%, transparent)" : "var(--border)";
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={data} margin={{ left: -8, right: 8, top: 6 }}>
        <defs>
          <linearGradient id="hoursGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={dark ? 0.3 : 0.22} /><stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        {!isDense(data.length) && <CartesianGrid stroke={grid} strokeDasharray="3 3" vertical={false} />}
        <XAxis dataKey="day" tick={{ fill: tick, fontSize: 11 }} axisLine={false} tickLine={false} />
        <YAxis width={36} tick={{ fill: tick, fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
        <Tooltip
          contentStyle={{ background: dark ? "#1C1C1A" : "var(--card)", border: `1px solid ${dark ? "color-mix(in oklch, var(--color-brand-500) 35%, transparent)" : "var(--border)"}`, borderRadius: 10, fontSize: 12 }}
          labelStyle={{ color: dark ? color : "var(--fg)" }} itemStyle={dark ? { color } : undefined}
          formatter={(v) => [`${v} ${unit}`, "Time"]} />
        {/* No draw-in animation: the chart is redrawn whenever the numbers refresh, and replaying it each time is just noise. */}
        <Area dataKey="hours" isAnimationActive={false} {...areaLook(data.length, color, "hoursGrad", { dot: { r: 3.5, fill: color, stroke: color }, activeDot: { r: 5 } })} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
