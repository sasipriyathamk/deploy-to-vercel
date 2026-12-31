/**
 * Pipzo V1 Feed & Detail Data Loaders.
 * Composes V0.1 data with True Age, Dev History, Run-State, Thesis, and Combined Read.
 */
import { sql } from "drizzle-orm";
import {LEGACY_V1_EVALUATION_CAP,legacyFeedLimit,legacyV1Filter} from "@/lib/ui/legacy-feed-scope";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import { loadV01Feed, loadV01TokenDetail, type V01FeedOptions } from "@/lib/v01/data";
import { getV01AiCostEstimate } from "@/lib/v01/ai-verdict";
import { buildV1CombinedRead } from "./combined-read";
import { batchLoadCachedV1Intel, ensureV1TokenIntel } from "./intel";
import { computeV1RunState, type McapPoint } from "./run-state";
import { batchLoadLatestV1Theses } from "./thesis-ai";
import type { V1FeedResponse, V1RunPhase, V1TokenCard, V1VerdictTier } from "./types";

export type V1FeedOptions = V01FeedOptions & {
  verdict?: V1VerdictTier | "all";
  phase?: V1RunPhase | "all";
  /** Return every matching card (no display limit). Used by the STRONG-entry capture cron. */
  uncapped?: boolean;
};

async function batchLoadMcapTimelines(db: AppDb, mints: string[]): Promise<Map<string, McapPoint[]>> {
  const out = new Map<string, McapPoint[]>();
  if (!mints.length) return out;
  const mintList = sql.join(mints.map((m) => sql`${m}`), sql`, `);

  const [pipzoRows, tshRows] = await Promise.all([
    asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT mint, observed_at, mcap_usd
        FROM pipzo.quotes
        WHERE mint IN (${mintList}) AND mcap_usd IS NOT NULL AND mcap_usd > 0
        ORDER BY mint, observed_at ASC
      `),
    ),
    asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT mint, observed_at, mcap_usd
        FROM public.token_score_history
        WHERE mint IN (${mintList}) AND mcap_usd IS NOT NULL AND mcap_usd > 0
        ORDER BY mint, observed_at ASC
      `),
    ),
  ]);

  const push = (r: Record<string, unknown>) => {
    const mint = String(r.mint);
    const tsMs = asDate(r.observed_at)?.getTime();
    const mcap = asNumber(r.mcap_usd);
    if (!tsMs || !mcap || mcap <= 0) return;
    let arr = out.get(mint);
    if (!arr) { arr = []; out.set(mint, arr); }
    arr.push({ tsMs, mcap });
  };
  for (const r of tshRows) push(r);
  for (const r of pipzoRows) push(r);
  return out;
}

export async function loadV1Feed(db: AppDb, opts: V1FeedOptions = {}): Promise<V1FeedResponse> {
  const publicScope=opts.readOnly!==false&&!opts.uncapped;const displayLimit=publicScope?legacyFeedLimit(opts.limit):opts.limit??80;
  const [v01, aiEstimate] = await Promise.all([
    loadV01Feed(db, {
      tab: opts.tab ?? "active",
      q: opts.q,
      minConf: opts.minConf,
      freshOnly: opts.freshOnly,
      limit: publicScope||opts.uncapped ? LEGACY_V1_EVALUATION_CAP : (opts.limit ?? 80),
      readOnly: opts.readOnly !== false,
    }),
    getV01AiCostEstimate(db),
  ]);

  const allCards = [...v01.running, ...v01.items];
  const uniqueMints = [...new Set(allCards.map((c) => c.mint))];
  const nowMs = Date.now();

  const [intelMap, timelineMap, thesisMap] = await Promise.all([
    batchLoadCachedV1Intel(db, uniqueMints, nowMs),
    batchLoadMcapTimelines(db, uniqueMints),
    batchLoadLatestV1Theses(db, uniqueMints),
  ]);

  const enrich = (c: (typeof allCards)[number]): V1TokenCard => {
    const intel = intelMap.get(c.mint);
    const pts = [...(timelineMap.get(c.mint) ?? [])];
    if (c.mcap != null && c.mcap > 0) {
      pts.push({ tsMs: c.priceAt ?? nowMs, mcap: c.mcap });
    }
    const runState = computeV1RunState(pts, nowMs);
    const trueAge = intel?.trueAge ?? {
      trueCreatedAt: c.pairCreatedAt,
      trueAgeHours: c.pairCreatedAt ? Math.round(((nowMs - c.pairCreatedAt) / 3_600_000) * 10) / 10 : null,
      keelSeenAt: c.seenAt,
      keelSeenAgeHours: c.seenAt ? Math.round(((nowMs - c.seenAt) / 3_600_000) * 10) / 10 : null,
      ageGapHours: null,
      creationSource: c.pairCreatedAt ? "pair_created_at" : null,
      bucket: "unknown" as const,
      label: "Unknown",
    };
    const dev = intel?.dev ?? {
      devWallet: null,
      totalLaunches: null,
      priorChecked: 0,
      ruggedOrDead: 0,
      reached100k: 0,
      reached1m: 0,
      serialLauncher: false,
      devHoldPct: null,
      devSoldOut: null,
      devRuggedFlag: false,
      gmgnRugRatio: null,
      launchpad: null,
      priorTokens: [],
      fetchedAt: null,
      summary: "Dev wallet not yet resolved",
    };
    const thesis = thesisMap.get(c.mint) ?? null;
    const combined = buildV1CombinedRead({
      confidence: c.confidence,
      smartCount: c.smartCount,
      kolCount: c.kolCount,
      mcap: c.mcap,
      below5k: c.below5k,
      trueAge,
      dev,
      runState,
      thesis,
    });
    return { ...c, trueAge, dev, runState, thesis, combined };
  };

  const enrichedRunning = v01.running.map(enrich);
  const enrichedItemsAll = v01.items.map(enrich);

  const verdictCounts: Record<V1VerdictTier, number> = { STRONG: 0, WATCH: 0, CAUTIOUS: 0, AVOID: 0 };
  for (const item of enrichedItemsAll) verdictCounts[item.combined.verdict]++;

  const selection=legacyV1Filter(enrichedItemsAll,{verdict:opts.verdict,phase:opts.phase,limit:displayLimit,uncapped:opts.uncapped});

  return {
    ...v01,
    running: enrichedRunning,
    items: selection.displayed,
    totalMatching: selection.matched,
    ...(publicScope?{evaluation:{baseMatching:v01.totalMatching,evaluated:enrichedItemsAll.length,cap:LEGACY_V1_EVALUATION_CAP,capped:v01.totalMatching>enrichedItemsAll.length,displayed:selection.displayed.length}}:{}),
    verdictCounts,
    aiEstimate,
  };
}

export async function loadV1TokenDetail(
  db: AppDb,
  mint: string,
  opts: { refreshIntel?: boolean; readOnly?: boolean; publicPresentation?: boolean } = {},
) {
  const [v01, intel, timelineMap, thesisMap, aiEstimate] = await Promise.all([
    loadV01TokenDetail(db, mint, { readOnly: opts.readOnly !== false, publicPresentation:opts.publicPresentation }),
    ensureV1TokenIntel(db, mint, { readOnly: opts.readOnly !== false, forceRefresh: opts.refreshIntel }),
    batchLoadMcapTimelines(db, [mint]),
    batchLoadLatestV1Theses(db, [mint]),
    getV01AiCostEstimate(db),
  ]);
  if (!v01) return null;

  const nowMs = Date.now();
  const t = v01.detail.item;
  const pts = [...(timelineMap.get(mint) ?? [])];
  if (t.mcap != null && t.mcap > 0) {
    pts.push({ tsMs: t.priceAt ?? nowMs, mcap: t.mcap });
  }
  const runState = computeV1RunState(pts, nowMs);
  const thesis = thesisMap.get(mint) ?? null;
  const combined = buildV1CombinedRead({
    confidence: t.confidence,
    smartCount: v01.smartCount,
    kolCount: v01.kolCount,
    mcap: t.mcap,
    below5k: v01.below5k,
    trueAge: intel.trueAge,
    dev: intel.dev,
    runState,
    thesis,
  });

  return {
    v01,
    trueAge: intel.trueAge,
    dev: intel.dev,
    runState,
    thesis,
    combined,
    aiEstimate,
  };
}
