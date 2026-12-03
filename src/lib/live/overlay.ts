import type { TokenRow } from "@/lib/tokens/view";
import type { LiveRow } from "@/lib/live/types";

/** Layer fresher numbers over table rows. Peaks never go down: the larger of old and new wins. */
export function overlayRows(rows: TokenRow[], live: Map<string, LiveRow>): TokenRow[] {
  if (live.size === 0) return rows;
  return rows.map((r) => {
    const l = live.get(r.mint);
    if (!l) return r;
    const next: TokenRow = { ...r, confidence: l.cf === undefined ? r.confidence : l.cf };
    if (l.p != null) next.priceUsd = l.p;
    if (l.c != null) next.mcapUsd = l.c;
    if (l.g != null) next.gainPct = l.g;
    if (l.pg != null) next.peakGainPct = Math.max(l.pg, r.peakGainPct ?? -Infinity);
    const peak = Math.max(l.pk ?? 0, r.peakMcapUsd ?? 0) || null;
    next.peakMcapUsd = peak;
    next.drawdownPct = l.dd ?? r.drawdownPct;
    next.priceAt = l.at ?? r.priceAt ?? null;
    if (r.lock && l.lk) {
      next.lock = {
        ...r.lock,
        gainPct: l.lk.g ?? r.lock.gainPct,
        peakGainPct: l.lk.pg == null ? r.lock.peakGainPct : Math.max(l.lk.pg, r.lock.peakGainPct ?? -Infinity),
      };
    }
    return next;
  });
}

/** "12s ago", "3m ago", "2h ago". Null/future -> "—". */
export function agoShort(at: number | null | undefined, now: number): string {
  if (at == null) return "—";
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 90) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m}m ago`;
  return `${Math.round(m / 60)}h ago`;
}

