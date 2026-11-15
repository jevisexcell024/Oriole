/** "20, 40, 60, 80" -> [20, 40, 60, 80]; null unless every number is between 1 and 99 and they ascend. */
export function parseBandEdges(text: string): number[] | null {
  const edges = text.split(",").map((v) => Number(v.trim())).filter((v) => !Number.isNaN(v));
  if (edges.length === 0) return null;
  const ascending = edges.every((v, i) => (i === 0 || v > edges[i - 1]) && v > 0 && v < 100);
  return ascending ? edges : null;
}

/** The score ranges the break points create, lowest first: [50, 70, 90] -> 0-49, 50-69, 70-89, 90-100. */
export function bandRanges(edges: number[]): { lo: number; hi: number }[] {
  const points = [0, ...edges, 101];
  return points.slice(0, -1).map((lo, i) => ({ lo, hi: points[i + 1] - 1 }));
}
