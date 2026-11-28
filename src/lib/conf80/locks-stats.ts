import type { LockTableRow } from "@/lib/conf80/locks-table";

export type BucketStat = { label: string; n: number; medianPeak: number | null; avgPeak: number | null; medianNow: number | null };

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export function bucketStats(rows: LockTableRow[], edges: { label: string; min: number; max: number }[]): BucketStat[] {
  return edges.map((b) => {
    const inB = rows.filter((r) => r.smart != null && r.smart >= b.min && r.smart <= b.max);
    const peaks = inB.map((r) => r.peakGainPct).filter((x): x is number => x != null);
    const nows = inB.map((r) => r.gainPct).filter((x): x is number => x != null);
    return {
      label: b.label,
      n: inB.length,
      medianPeak: median(peaks),
      avgPeak: peaks.length ? peaks.reduce((a, c) => a + c, 0) / peaks.length : null,
      medianNow: median(nows),
    };
  });
}

/** The buckets asked for (0 / 1–2 / 3–5 / 6+) and a wider set that fits GMGN's scale (counts run into the hundreds). */
export const SM_BUCKETS_ASKED = [
  { label: "0", min: 0, max: 0 }, { label: "1–2", min: 1, max: 2 }, { label: "3–5", min: 3, max: 5 }, { label: "6+", min: 6, max: Infinity },
];
export const SM_BUCKETS_WIDE = [
  { label: "0–24", min: 0, max: 24 }, { label: "25–74", min: 25, max: 74 }, { label: "75–149", min: 75, max: 149 }, { label: "150+", min: 150, max: Infinity },
];
