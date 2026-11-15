// Charts with plenty of data points switch to a lighter "many points" look: a thin straight-segment line,
// a flat pale fill, no dots, no grid and no value axis (hovering still shows the numbers; the labels along
// the bottom stay so a time chart can still be read). With few points they keep the original look (smooth
// curve, gradient fill, dots), because a handful of points reads better that way.
export const DENSE_POINTS = 20;
export const isDense = (points: number): boolean => points >= DENSE_POINTS;

interface Sparse {
  /** The dots shown at each point when the chart is NOT dense. */
  dot?: boolean | { r: number; fill?: string; stroke?: string; strokeWidth?: number };
  activeDot?: { r: number };
  strokeWidth?: number;
}

/** Props for a recharts <Area> series. */
export function areaLook(points: number, color: string, gradientId: string, sparse: Sparse = {}) {
  if (isDense(points)) {
    return { type: "linear" as const, stroke: color, strokeWidth: 1.5, fill: color, fillOpacity: 0.12, dot: false as const, activeDot: { r: 3, fill: color, strokeWidth: 0 } };
  }
  return {
    type: "monotone" as const, stroke: color, strokeWidth: sparse.strokeWidth ?? 2, fill: `url(#${gradientId})`,
    dot: sparse.dot ?? false, ...(sparse.activeDot ? { activeDot: sparse.activeDot } : {}),
  };
}

/** Props for a recharts <Line> series. */
export function lineLook(points: number, color: string, sparse: Sparse = {}) {
  if (isDense(points)) return { type: "linear" as const, stroke: color, strokeWidth: 1.5, dot: false as const, activeDot: { r: 3, fill: color, strokeWidth: 0 } };
  return { type: "monotone" as const, stroke: color, strokeWidth: sparse.strokeWidth ?? 1.5, dot: sparse.dot ?? false, activeDot: sparse.activeDot ?? { r: 4 } };
}
