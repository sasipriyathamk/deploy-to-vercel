import type { Quote } from "./outcomes";

type Event = { mint: string; observedAt: number; receivedAt: number; id: string };
type Reading = Event & { momentum: number };
type Price = Event & Pick<Quote, "marketCap" | "pool"> & { unit: string; stale: boolean };
type Lock = { mint: string; at: number; pool: string; timelyB: boolean | null };
const minute = 60000;

// Caller supplies one source series. Both clocks must be known before using a row.
function arrivals<T extends Event>(rows: readonly T[], mint: string, asOf: number) {
  return rows.filter(r => r.mint === mint && r.id && Number.isFinite(r.observedAt)
    && Number.isFinite(r.receivedAt) && r.observedAt <= r.receivedAt && r.receivedAt <= asOf)
    .sort((a,b) => a.receivedAt - b.receivedAt || a.id.localeCompare(b.id));
}

export function lateMomentum(lock: Lock, readings: readonly Reading[], asOf: number) {
  if (lock.timelyB === true) return { status: "already-timely" } as const;
  if (lock.timelyB === null) return { status: "unknown-timely" } as const;
  const end = lock.at + 15 * minute;
  const seen = new Set<string>();
  const rows = arrivals(readings, lock.mint, Math.min(asOf, end));
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.receivedAt <= lock.at || row.receivedAt - row.observedAt > 15 * minute
      || !(row.momentum >= 95 && row.momentum <= 100)) continue;
    if (rows.some(r => r.receivedAt === row.receivedAt && r.momentum !== row.momentum))
      return { status: "ambiguous" } as const;
    return { status: "signal", at: row.receivedAt, id: row.id } as const;
  }
  return { status: asOf < end ? "pending" : "no-signal" } as const;
}

export function actionablePrice(lock: Pick<Lock, "mint" | "pool">, decision: number,
  prices: readonly Price[], asOf: number) {
  if (!lock.pool) return { status: "invalid-pool" } as const;
  const end = decision + 5 * minute;
  const rows = arrivals(prices, lock.mint, Math.min(end, asOf)).filter(r =>
    r.observedAt > decision && r.pool === lock.pool && r.unit === "USD" && r.stale === false
    && Number.isFinite(r.marketCap) && r.marketCap > 0);
  const first = rows[0];
  if (!first) return { status: asOf < end ? "pending" : "unpriced" } as const;
  if (rows.some(r => r.receivedAt === first.receivedAt && r.marketCap !== first.marketCap))
    return { status: "ambiguous" } as const;
  return { status: "priced", at: first.receivedAt, observedAt: first.observedAt,
    marketCap: first.marketCap, pool: first.pool, id: first.id } as const;
}
