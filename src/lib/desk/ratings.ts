import type { Token } from "./model";

const labels = {
  base: "Base",
  liquidity: "Liquidity",
  volume: "Volume",
  buyPressure: "Buy pressure",
  holders: "Holders",
  authorities: "Authorities",
  rugcheck: "RugCheck",
  age: "Age",
  venue: "Venue",
  drawdown: "Drawdown",
  postEntry: "Post-entry",
};
export function explainRating(t: Token, row: Record<string, unknown>) {
  const b = row.score_breakdown as Record<string, unknown> | null;
  const factors = Object.entries(labels).flatMap(([key, label]) => {
    const v = b?.[key];
    return typeof v === "number" && Number.isFinite(v)
      ? [{ label, value: v }]
      : [];
  });
  const valid =
    t.tokenScore != null &&
    b?.total === t.tokenScore &&
    factors.length === Object.keys(labels).length &&
    Math.min(
      100,
      Math.max(0, Math.round(factors.reduce((s, f) => s + f.value, 0))),
    ) === t.tokenScore;
  const reasons =
    Array.isArray(row.confidence_reasons) &&
    row.confidence === t.auto &&
    !t.bookFallback
      ? row.confidence_reasons
          .filter(
            (v): v is string =>
              typeof v === "string" &&
              !/wallet|conviction|[a-z0-9]{32}/i.test(v),
          )
          .slice(0, 4)
          .map((v) => v.slice(0, 100))
      : [];
  return { reasons, factors: valid ? factors : [] };
}
export function warnings(t: Token, mc = t.latest.mc) {
  const messages: string[] = [];
  if (
    t.auto != null &&
    t.auto >= 80 &&
    t.lock != null &&
    t.lock > 0 &&
    mc != null &&
    mc < 0.8 * t.lock
  )
    messages.push("High confidence · below 80% of lock MC");
  if (t.lockScore != null && t.lockScore >= 80 && t.auto != null && t.auto < 80)
    messages.push("Confidence fell below 80");
  if (t.bookFallback) messages.push("Confidence from lock book");
  if (t.confidencePending || t.scorePending)
    messages.push(
      [t.confidencePending ? "Confidence" : "", t.scorePending ? "Score" : ""]
        .filter(Boolean)
        .join(" and ") + " awaiting confirmation",
    );
  return messages;
}
