/** Frozen entry MC buckets shared by discovery and lock analysis. Upper endpoints
 * are exclusive except the inclusive $600K and $15M upper boundaries. */
export const ENTRY_BANDS = [
  { key: "any", label: "Any entry MC", min: null, max: null },
  { key: "under11", label: "<$11K", min: 0, max: 11000 },
  { key: "11-25", label: "$11–25K", min: 11000, max: 25000 },
  { key: "25-50", label: "$25–50K", min: 25000, max: 50000 },
  { key: "50-100", label: "$50–100K", min: 50000, max: 100000 },
  { key: "100-200", label: "$100–200K", min: 100000, max: 200000 },
  { key: "200-600", label: "$200–600K", min: 200000, max: 600000 },
  { key: "over600", label: "$600K–$15M", min: 600000, max: 15000000 },
  { key: "over15m", label: ">$15M", min: 15000000, max: null },
] as const;
export type EntryBand = typeof ENTRY_BANDS[number]["key"];
export const entryBandOf = (v: unknown): EntryBand => ENTRY_BANDS.find(b => b.key === v)?.key ?? "any";
export function matchesEntryBand(mc: number | null | undefined, key: EntryBand): boolean {
  if (key === "any") return true;
  if (mc == null || !Number.isFinite(mc) || mc <= 0) return false;
  const b = ENTRY_BANDS.find(b => b.key === key)!;
  return (b.min == null || ((key === "over600" || key === "over15m") ? mc > b.min : mc >= b.min)) &&
    (b.max == null || ((key === "200-600" || key === "over600") ? mc <= b.max : mc < b.max));
}
/** SQL uses only a caller-provided constant expression and validated enum bounds. */
export function entryBandSql(expr: string, key: EntryBand): string {
  if (key === "any") return "";
  const b = ENTRY_BANDS.find(b => b.key === key)!;
  return `AND (${expr}) > 0${b.min == null ? "" : ` AND (${expr}) ${(key === "over600" || key === "over15m") ? ">" : ">="} ${b.min}`}${b.max == null ? "" : ` AND (${expr}) ${(key === "200-600" || key === "over600") ? "<=" : "<"} ${b.max}`}`;
}
