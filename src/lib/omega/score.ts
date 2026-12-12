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
};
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
  }[] = [];
  function add(
    name: string,
    max: number,
    points: number | null,
    detail: string,
  ) {
    factors.push({ name, max, points, detail });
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
    confidence == null ? null : Math.round(confidence * 0.15),
    confidence == null ? "No fresh reading" : confidence + " / 100",
  );
  if (!quality)
    add("Buyer quality", 30, null, "No rank snapshot in the past hour");
  for (const f of quality?.factors ?? []) {
    add(
      f.label,
      5,
      quality && !quality.stale && f.points != null ? f.points / 2 : null,
      quality?.stale
        ? "Stale rank"
        : f.points == null || f.value == null
          ? "Insufficient data"
          : (f.value * 100).toFixed(1) + "%",
    );
  }
  add(
    "Distance from discovery",
    10,
    !price
      ? null
      : ratio < 0.5 || ratio >= 3
        ? 0
        : ratio <= 1.5
          ? 10
          : ratio <= 2
            ? 6
            : 2,
    price ? xs(ratio) + " since first seen" : "Missing baseline or stale price",
  );
  add(
    "Liquidity",
    10,
    liq == null
      ? null
      : liq < 5000
        ? 0
        : Math.min(10, Math.floor((100 * liq) / e.mc!)),
    liq == null ? "No fresh depth" : usd(liq) + " pool liquidity",
  );
  // No Deepnets data is available: default from Intel wallet count (3+ = full, 2 = half, fewer = unused).
  const deepnetsDefault = !reviewed ? (e.intel >= 3 ? 10 : e.intel === 2 ? 5 : null) : null;
  add(
    "Deepnets",
    10,
    !reviewed
      ? deepnetsDefault
      : e.review === "clean" && e.safe !== false
        ? e.safe
          ? 10
          : 6
        : 0,
    !reviewed && deepnetsDefault != null
      ? "Default · " + e.intel + " Intel wallets, no Deepnets review"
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
  );
  // Social research failed or missing: default from Keel confidence (90+ = full, 85-89 = 75%).
  const socialDefault =
    mentions == null && confidence != null
      ? confidence >= 90 ? 3 : confidence >= 85 ? 2.25 : null
      : null;
  add(
    "Public research",
    3,
    mentions == null ? socialDefault : Math.min(3, mentions),
    mentions == null
      ? socialDefault != null
        ? "Default · " + (confidence! >= 90 ? "100" : "75") + "% from Keel confidence " + confidence
        : "No recent search"
      : mentions + " confirmed posts in 24h",
  );
  add(
    "FOMO authors",
    2,
    authors == null ? null : Math.min(2, authors),
    authors == null ? "No recent snapshot" : authors + " authors before lock",
  );
  const coverage = factors.reduce(
    (s, f) => s + (f.points == null ? 0 : f.max),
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
    price && coverage >= 50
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
    factors,
    risks,
    ratio,
    rankAt: quality?.at ?? null,
    baseline: quality?.prior?.at ?? null,
    mentions,
    authors,
  };
}
