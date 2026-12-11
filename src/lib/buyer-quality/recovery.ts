import type { Quote } from "./outcomes";

type Tick = Quote & { id: string; mint: string; stale: boolean; unit: string };
type Entry = Pick<Tick, "mint" | "pool" | "marketCap"> & { at: number };

// One provider series per call. Process in receipt order so late ticks cannot
// replace evidence already used to confirm a recovery.
export function recovery(entry: Entry, ticks: readonly Tick[], asOf: number) {
  const end = Math.min(asOf, entry.at + 6 * 3600000);
  const rows = ticks.filter(t => t.id && t.mint === entry.mint && t.pool === entry.pool
    && t.unit === "USD" && t.stale === false && t.observedAt > entry.at
    && t.availableAt >= t.observedAt && t.availableAt <= end
    && Number.isFinite(t.marketCap) && t.marketCap > 0)
    .sort((a,b) => a.availableAt - b.availableAt || a.observedAt - b.observedAt);
  let peak = entry.marketCap;
  let floor: number | null = null;
  let previous: Tick | undefined;
  let crashAt: number | null = null;
  let bounce: { at: number; basis: number; evidence: string[] } | null = null;
  let reclaimAt: number | null = null;
  const bands = new Map<number, number>();
  const seen = new Map<string, Tick>();
  const times = new Map<number, number>();
  let ambiguous = false;
  for (const t of rows) {
    const copy = seen.get(t.id);
    if ((copy && copy.observedAt !== t.observedAt) ||
        (times.has(t.observedAt) && times.get(t.observedAt) !== t.marketCap)) {
      ambiguous = true;
      if (bounce?.at === t.availableAt) bounce = null;
      break;
    }
    if (copy || times.has(t.observedAt)) continue;
    seen.set(t.id,t);
    times.set(t.observedAt,t.marketCap);
    const a = previous;
    if (a && t.observedAt < a.observedAt) continue;
    previous = t;
    if (!a) continue;
    const gap = t.observedAt - a.observedAt;
    const low = Math.min(t.marketCap,a.marketCap);
    const high = Math.max(t.marketCap,a.marketCap);
    if (gap < 60000 || gap > 900000 || high === low || high > 2 * low) continue;
    if (crashAt === null) peak = Math.max(peak,low);
    for (const band of [50,70,90]) {
      if (high <= peak * ((100-band)/100) && !bands.has(band)) bands.set(band,t.availableAt);
    }
    if (floor === null) {
      if (high <= peak * .3) {
        crashAt = t.availableAt;
        floor = high;
      }
      continue;
    }
    if (!bounce) {
      floor = Math.min(floor,high);
      if (crashAt !== null && a.observedAt > crashAt && low >= floor * 1.5)
        bounce = { at: t.availableAt, basis: t.marketCap, evidence: [a.id,t.id] };
    } else if (a.observedAt > bounce.at && low >= peak) reclaimAt ??= t.availableAt;
  }
  return { peak, floor, crashAt, bounce, reclaimAt, bands: Object.fromEntries(bands), ambiguous };
}
