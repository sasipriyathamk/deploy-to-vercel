import { dnScore, type DN, type FomoSummary } from "./quality";
export type N = number | null;
export type Status = "Unreviewed" | "Reviewed" | "Needs follow-up";
export type Review = {
  social: N;
  fomo: N;
  intel: N;
  manual: N;
  status: Status;
  safetyChecked: boolean;
  thesisChecked: boolean;
  socialChecked: boolean;
  editor: string;
  revision: number;
  updated: number | null;
};
export type Notes = Review & {
  socialNotes: string;
  fomoText: string;
  deepnetsNotes: string;
  reason: string;
  lesson: string;
};
export const blank: Notes = {
  social: null,
  fomo: null,
  intel: null,
  manual: null,
  status: "Unreviewed",
  safetyChecked: false,
  thesisChecked: false,
  socialChecked: false,
  editor: "",
  revision: 0,
  updated: null,
  socialNotes: "",
  fomoText: "",
  deepnetsNotes: "",
  reason: "",
  lesson: "",
};
export type Sample = {
  at: number;
  mc: N;
  price: N;
  liq: N;
  holders: N;
  buys: N;
  sells: N;
  source: string;
};
export type Token = {
  mint: string;
  symbol: string;
  name: string;
  image: string | null;
  at: number;
  lock: N;
  lockPrice: N;
  dn?: DN | null;
  fomo?: FomoSummary | null;
  xAt?: N;
  priceAt?: N;
  rankHolders?: N;
  paidAt?: N;
  ctoAt?: N;
  lockLiq?: N;
  lockLp?: N;
  lpAt?: N;
  bookPeak?: N;
  hitAt?: N;
  lockScore: N;
  tokenScore?: N;
  scorePending?: boolean;
  confidencePending?: boolean;
  bookFallback?: boolean;
  checkedAt?: N;
  auto: N;
  first: N;
  latest: Sample;
  mintOff: boolean | null;
  freezeOff: boolean | null;
  top: N;
  bundle: N;
  dev: N;
  lp: N;
  safety: N;
  momentum: N;
  flow: N;
  smart: N;
  tracked: number;
  sol: N;
  pressure: N;
  quality: N;
  growth: N;
  trail: number[];
  x: string | null;
  site: string | null;
  telegram: string | null;
  review: Review;
};
export type Scored = {
  mint: string;
  at: number;
  auto: N;
  manual: N;
  status: Status;
  lockScore: N;
  tokenScore: N;
  delta: N;
  logOnly?: boolean;
  gain: N;
  deepnets: N;
};
export const day = (at: number) =>
  new Date(at + 19800000).toISOString().slice(0, 10);
export const change = (value: N, base: N) =>
  value != null && base != null && base > 0 ? (value / base - 1) * 100 : null;
export const deep = (n: N) =>
  n == null ? null : n >= 3 ? 100 : n === 2 ? 50 : n === 1 ? 25 : 0;
export const fmt = (v: N, d = 1) =>
  v == null
    ? "N/A · fallback"
    : v.toLocaleString("en-US", { maximumFractionDigits: d });
export const pct = (v: N) =>
  v == null ? fmt(null) : (v > 0 ? "+" : "") + fmt(v) + "%";
export const money = (v: N) =>
  v == null
    ? fmt(null)
    : "$" +
      (v >= 1e6
        ? fmt(v / 1e6, 2) + "M"
        : v >= 1000
          ? fmt(v / 1000, 1) + "K"
          : v.toLocaleString("en-US", { maximumSignificantDigits: 5 }));
export const clock = (t: number) =>
  new Date(t).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const progress = (r: Review) =>
  [r.safetyChecked, r.thesisChecked, r.socialChecked, r.manual != null].filter(
    Boolean,
  ).length;
export const numeric = (v: N): v is number => v != null && Number.isFinite(v);
export function mean(values: N[]) {
  const a = values.filter(numeric);
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
}
export function score(t: Token, mc = t.latest.mc): Scored {
  return {
    mint: t.mint,
    at: t.at,
    auto: t.auto,
    lockScore: t.lockScore,
    tokenScore: t.tokenScore ?? null,
    delta: t.auto != null && t.lockScore != null ? t.auto - t.lockScore : null,
    manual: t.review.manual,
    status: t.review.status,
    logOnly: (t.lock ?? 0) > 15000000,
    gain: (t.lock ?? 0) > 15000000 ? null : change(mc, t.lock),
    deepnets: dnScore(t.dn),
  };
}
export function performanceOf(values: N[]) {
  const a = values.filter(numeric).sort((a, b) => a - b),
    n = a.length;
  return {
    priced: n,
    win: n ? (100 * a.filter((x) => x > 0).length) / n : null,
    median: n ? (a[Math.floor((n - 1) / 2)] + a[Math.floor(n / 2)]) / 2 : null,
    best: a[n - 1] ?? null,
    worst: a[0] ?? null,
  };
}
export function stats(all: Scored[]) {
  const rows = all.filter((r) => !r.logOnly);
  return {
    count: rows.length,
    ...performanceOf(rows.map((r) => r.gain)),
    auto: mean(rows.map((r) => r.auto)),
    manual: mean(rows.map((r) => r.manual)),
    pending: rows.filter((r) => r.manual == null || r.status === "Unreviewed")
      .length,
  };
}
export function csv(rows: Scored[]) {
  const quote = (v: unknown) => {
    const s = String(v ?? "");
    return (
      '"' +
      (typeof v === "string" && /^[\s]*[=+@-]/.test(s) ? "'" : "") +
      s.replaceAll('"', '""') +
      '"'
    );
  };
  return [
    [
      "Lock IST",
      "Mint",
      "MC change %",
      "Lock confidence",
      "Current confidence",
      "Confidence change",
      "Token score",
      "Manual",
      "Deepnets",
      "Review",
    ],
    ...rows.map((r) => [
      new Date(r.at + 19800000).toISOString().slice(0, 19),
      r.mint,
      r.gain,
      r.lockScore,
      r.auto,
      r.delta,
      r.tokenScore,
      r.manual,
      r.deepnets,
      r.status,
    ]),
  ]
    .map((r) => r.map(quote).join(","))
    .join("\r\n");
}
export const orders = {
  at: "Lock time",
  gain: "% since lock",
  auto: "Confidence now",
  lockScore: "Lock confidence",
  tokenScore: "Token score",
  delta: "Confidence change",
  manual: "Manual score",
  deepnets: "Deepnets",
};
export type Order = keyof typeof orders;
export const windows = ["All", "Today", "7d"];
export const filters = [
  "Everyone",
  "Winners",
  "Losers",
  "Unreviewed",
  "Needs follow-up",
];
export function match(r: Scored, date: string, filter: string, now: number) {
  const d = day(r.at);
  if (
    date === "Today"
      ? d !== day(now)
      : date === "7d"
        ? d < day(now - 6 * 86400000)
        : date && date !== "All" && date !== d
  )
    return false;
  return filter === "Winners"
    ? (r.gain ?? 0) > 0
    : filter === "Losers"
      ? (r.gain ?? 0) < 0
      : filter === "Unreviewed" || filter === "Needs follow-up"
        ? r.status === filter
        : true;
}
export function compare(a: Scored, b: Scored, key: Order) {
  return (b[key] ?? -Infinity) - (a[key] ?? -Infinity) || b.at - a.at;
}
