import { dnScore } from "../desk/quality";
import { buyerQuality, type RankReading } from "@/lib/buyer-quality/score";
import type { MentionSources } from "@/lib/socials/mentions";
import { usd, xs } from "@/lib/ui/format";

const min = 60000,
  day = 1440 * min;
export type Evidence = {
  now: number;
  buyers: number;
  recent: number;
  sellers: number;
  first: number | null;
  mc: number | null;
  priceAt: number | null;
  liquidity: number | null;
  liquidityAt: number | null;
  confidence: number | null;
  confidenceAt: number | null;
  ranks: RankReading[];
  review: string | null;
  safe: boolean | null;
  reviewAt: number | null;
  supply: number | null;
  mentions: MentionSources;
  authors: number | null;
  authorsAt: number | null;
  /** Distinct tracked (Intel) wallets that bought: max of 24h buyers and the Multi Intel count. */
  intel: number;
  /** Buyers that are known public-figure or smart wallets. */
  smartOverlap: number;
  /** Pump.fun bonding-curve SOL reserves in USD, read on chain when DexScreener has no liquidity. */
  curveLiq: number | null;
  curveLiqAt: number | null;
};
export type Tag = "real" | "fallback" | "est" | "proxy" | "curve";
function social(e: Evidence) {
  const links = new Set<string>();
  let checked = false;
  for (const source of Object.values(e.mentions)) {
    if (!source || !Array.isArray(source.items)) continue;
    const at = Date.parse(source.checkedAt);
    if (!(at <= e.now && at >= e.now - day)) continue;
    checked = true;
    for (const item of source.items) {
      const seen = Date.parse(item?.firstSeenAt),
        published = Date.parse(item?.publishedAt ?? "");
      if (
        item?.confirmed === true &&
        typeof item.url === "string" &&
        item.url.startsWith("https://") &&
        seen <= at &&
        seen >= e.now - day &&
        published >= e.now - day &&
        published <= seen
      )
        links.add(item.url.split("#")[0]);
    }
  }
  return checked ? links.size : null;
}
export function omega(e: Evidence) {
  const fresh = (t: number | null, ttl = 20 * min) =>
    t != null && t <= e.now && t >= e.now - ttl;
  const quality = buyerQuality(e.ranks, e.now);
  const ratio =
    e.mc != null && e.mc > 0 && e.first != null && e.first > 0
      ? e.mc / e.first
      : null;
  const price = fresh(e.priceAt) && ratio != null;
  const liq =
    price && fresh(e.liquidityAt) && e.liquidity != null && e.liquidity >= 0
      ? e.liquidity
      : null;
  // Confidence is recomputed by Keel's own refresh for a few tokens per run, so it keeps a 2h window.
  const confidence =
    fresh(e.confidenceAt, 120 * min) &&
    e.confidence != null &&
    e.confidence >= 0 &&
    e.confidence <= 100
      ? e.confidence
      : null;
  const mentions = social(e);
  const authors =
    fresh(e.authorsAt, day) && e.authors != null && e.authors >= 0
      ? e.authors
      : null;
  const reviewed = fresh(e.reviewAt, day) && e.review != null;
  const factors: {
    name: string;
    max: number;
    points: number | null;
    detail: string;
    tag: Tag;
  }[] = [];
  function add(
    name: string,
    max: number,
    points: number | null,
    detail: string,
    tag: Tag = "real",
  ) {
    factors.push({ name, max, points, detail, tag });
  }
  add(
    "Tracked demand",
    20,
    Math.max(
      0,
      Math.min(20, Math.min(3, e.recent) * 6 + Math.min(e.buyers, 2)) -
        Math.min(4, e.sellers) * 4,
    ),
    e.recent +
      (e.recent === 1 ? " buyer · " : " buyers · ") +
      e.sellers +
      (e.sellers === 1 ? " seller" : " sellers") +
      " in 30m",
  );
  add(
    "Keel confidence",
    15,
    confidence == null ? 7.5 : Math.round(confidence * 0.15),
    confidence == null ? "Fallback · no fresh reading, neutral 50%" : confidence + " / 100",
    confidence == null ? "fallback" : "real",
  );
  if (quality && !quality.stale) {
    for (const f of quality.factors) {
      add(
        f.label,
        5,
        f.points != null ? f.points / 2 : 2.5,
        f.points == null || f.value == null
          ? "Fallback · insufficient data, neutral 50%"
          : (f.value * 100).toFixed(1) + "%",
        f.points == null || f.value == null ? "fallback" : "real",
      );
    }
  } else {
    // No fresh GMGN rank readings: proxy from data Keel already has (max 30).
    const total = e.buyers + e.sellers;
    const intelPts = (Math.min(e.intel, 4) / 4) * 12;
    const flowPts = total > 0 ? (1 - e.sellers / total) * 6 : 3;
    const knownPts = (Math.min(e.smartOverlap, 3) / 3) * 6;
    const proxy = Math.round((intelPts + flowPts + knownPts + 3) * 2) / 2;
    add(
      "Buyer quality",
      30,
      proxy,
      "Proxy · " +
        e.intel + " Intel wallets, " +
        e.smartOverlap + " known figure wallets, " +
        e.sellers + " sellers; bot and bundler share unknown (neutral)",
      "proxy",
    );
  }
  add(
    "Distance from discovery",
    10,
    !price
      ? 5
      : ratio < 0.5 || ratio >= 3
        ? 0
        : ratio <= 1.5
          ? 10
          : ratio <= 2
            ? 6
            : 2,
    price ? xs(ratio) + " since first seen" : "Fallback · price or baseline not fresh, neutral 50%",
    price ? "real" : "fallback",
  );
  const curve =
    liq == null && fresh(e.curveLiqAt, 60 * min) && e.curveLiq != null && e.curveLiq >= 0 && e.mc != null && e.mc > 0
      ? e.curveLiq
      : null;
  add(
    "Liquidity",
    10,
    liq != null
      ? liq < 5000
        ? 0
        : Math.min(10, Math.floor((100 * liq) / e.mc!))
      : curve != null
        ? Math.min(10, Math.floor((100 * curve) / e.mc!))
        : 3,
    liq != null
      ? usd(liq) + " pool liquidity"
      : curve != null
        ? "Curve · " + usd(curve) + " SOL in the bonding curve"
        : "Est · no pool or curve reading, 30% of the maximum",
    liq != null ? "real" : curve != null ? "curve" : "est",
  );
  // No Deepnets data is available: default from Intel wallet count (3+ = full, 2 = half, fewer = unused).
  const deepnetsDefault = !reviewed ? (e.intel >= 3 ? 10 : 5) : null;
  add(
    "Deepnets",
    10,
    !reviewed
      ? deepnetsDefault
      : e.review === "risky" ? Math.round((dnScore({ status: "risky", safeLiquidity:e.safe, walletSupplyPct:e.supply }) ?? 0)/10) : e.review === "clean" && e.safe !== false
        ? e.safe
          ? 10
          : 6
        : 0,
    !reviewed && deepnetsDefault != null
      ? "Fallback · " + e.intel + " Intel wallets, no Deepnets review" + (e.intel < 2 ? " (neutral 50%)" : "")
      : e.review
      ? [
          e.review,
          e.safe === false
            ? "unsafe liquidity"
            : e.safe
              ? "safe liquidity"
              : "liquidity unverified",
          e.supply == null ? "" : e.supply + "% wallet supply",
          reviewed ? "" : "expired",
        ]
          .filter(Boolean)
          .join(" · ")
      : "Unreviewed",
    reviewed ? "real" : "fallback",
  );
  // Social research failed or missing: default from Keel confidence (90+ = full, 85-89 = 75%).
  const socialDefault =
    mentions == null
      ? confidence != null && confidence >= 90 ? 3 : confidence != null && confidence >= 85 ? 2.25 : 1.5
      : null;
  add(
    "Public research",
    3,
    mentions == null ? socialDefault : Math.min(3, mentions),
    mentions == null
      ? "Fallback · " + (confidence != null && confidence >= 90 ? "100" : confidence != null && confidence >= 85 ? "75" : "50") + "% from Keel confidence " + (confidence ?? "n/a") + ", no search"
      : mentions + " confirmed posts in 24h",
    mentions == null ? "fallback" : "real",
  );
  add(
    "FOMO authors",
    2,
    authors == null ? (confidence != null && confidence >= 90 ? 2 : confidence != null && confidence >= 85 ? 1.5 : 1) : Math.min(2, authors),
    authors == null
      ? "Fallback · " + (confidence != null && confidence >= 90 ? "100" : confidence != null && confidence >= 85 ? "75" : "50") + "% from Keel confidence " + (confidence ?? "n/a") + ", no FOMO snapshot"
      : authors + " authors before lock",
    authors == null ? "fallback" : "real",
  );
  const coverage = factors.reduce(
    (s, f) => s + (f.points == null ? 0 : f.max),
    0,
  );
  const realCoverage = factors.reduce(
    (s, f) => s + (f.points != null && f.tag === "real" ? f.max : 0),
    0,
  );
  const fallbackPoints = factors.reduce(
    (s, f) => s + (f.points != null && f.tag !== "real" ? f.points : 0),
    0,
  );
  const earned = factors.reduce((s, f) => s + (f.points ?? 0), 0);
  const risks = [
    e.review === "dangerous" && "Dangerous Deepnets review",
    e.safe === false && "Unsafe liquidity review",
    liq != null && liq < 5000 && "Thin liquidity",
    price && ratio >= 3 && "Extended beyond 3×",
    price && ratio < 0.5 && "Down over 50%",
    e.review === "risky" && "Risky Deepnets review",
    e.sellers > 0 && e.sellers >= e.recent && "Sellers match or exceed buyers",
    ...(!quality?.stale ? (quality?.warnings ?? []) : []),
  ].filter((x): x is string => !!x);
  const blocked =
    e.review === "dangerous" || e.safe === false || (liq != null && liq < 5000);
  const score =
    coverage >= 50
      ? Math.round(Math.min(earned, blocked ? 29 : risks.length ? 59 : 100))
      : null;
  const state = blocked
    ? "Blocked"
    : risks.length
      ? "Risk"
      : score == null
        ? "Pending"
        : score >= 70 &&
            e.recent >= 2 &&
            liq != null &&
            reviewed &&
            e.review === "clean" &&
            e.safe === true &&
            quality?.score != null &&
            !quality.stale
          ? "Priority"
          : "Watch";
  const catalysts = [
    e.recent >= 2 && e.recent + " distinct buyers in 30m",
    ...(quality && !quality.stale
      ? quality.factors
          .slice(0, 3)
          .filter((f) => f.points != null && f.points >= 8)
          .map((f) => f.label + " " + ((f.value ?? 0) * 100).toFixed(1) + "%")
      : []),
    reviewed &&
      e.review === "clean" &&
      e.safe === true &&
      "Clean Deepnets review with safe liquidity",
    mentions != null && mentions > 0 && "Mint confirmed in public posts",
    authors != null && authors >= 2 && authors + " pre-lock authors",
  ].filter((x): x is string => !!x);
  return {
    catalysts,
    score,
    state,
    earned,
    coverage,
    realCoverage,
    fallbackPoints,
    factors,
    risks,
    ratio,
    rankAt: quality?.at ?? null,
    baseline: quality?.prior?.at ?? null,
    mentions,
    authors,
  };
}
