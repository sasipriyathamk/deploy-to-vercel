/** CRY-59 source labels (client-safe: no imports). Order = priority, best first. */
export const SOURCE_LABELS = ["gmgn_smart", "gmgn_kol", "dex_trending", "gmgn_trending", "dex_boost", "dex_paid"] as const;
export type SourceLabel = (typeof SOURCE_LABELS)[number];
export const SOURCE_TEXT: Record<SourceLabel, string> = {
  gmgn_smart: "GMGN smart buy",
  gmgn_kol: "GMGN KOL buy",
  dex_trending: "Dex trending",
  gmgn_trending: "GMGN trending",
  dex_boost: "Dex boost",
  dex_paid: "Dex paid",
};
export const SOURCE_SHORT: Record<SourceLabel, string> = {
  gmgn_smart: "G·smart", gmgn_kol: "G·KOL", dex_trending: "Dex·trend", gmgn_trending: "G·trend", dex_boost: "Dex·boost", dex_paid: "Dex·paid",
};
export const isSourceLabel = (v: unknown): v is SourceLabel => typeof v === "string" && (SOURCE_LABELS as readonly string[]).includes(v);
export function sourceLabelsOf(v: unknown): SourceLabel[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" && v.startsWith("{") ? v.slice(1, -1).split(",") : [];
  return SOURCE_LABELS.filter((s) => arr.includes(s));
}
