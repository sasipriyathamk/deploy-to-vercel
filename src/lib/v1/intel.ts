import {providerFetch} from "@/lib/market";
/**
 * Pipzo V1 Token Age & Dev History Intelligence (Free sources, cached in pipzo schema).
 *
 * Sources (priority order, respecting Keel's Helius RPC budget):
 * 1. Existing DB cache: pipzo.token_intel_v1 + pipzo.dev_profiles_v1 (instant, 0 external calls)
 * 2. Free Rugcheck public report: https://api.rugcheck.xyz/v1/tokens/{mint}/report
 *    (returns creator wallet, creatorBalance, creatorTokens[], detectedAt, rugged, launchpad)
 * 3. Existing public.tokens.gmgn & pair_created_at (createdAt, creatorCreated, rugRatio, devHoldRate)
 * 4. DexScreener public endpoint fallback (only if creation timestamp still missing)
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asNumber, asRows } from "@/lib/db/rows";
import type { V1DevProfile, V1PriorLaunch, V1TrueAge, V1TrueAgeBucket } from "./types";

const RUGCHECK_TIMEOUT_MS = 6_000;
const DEV_CACHE_TTL_MS = 24 * 3_600_000;

export function formatAgeHours(h: number | null): string {
  if (h == null || !Number.isFinite(h)) return "Unknown";
  if (h < 1) return Math.max(1, Math.round(h * 60)) + "m";
  if (h < 48) return h.toFixed(1) + "h";
  return (h / 24).toFixed(1) + "d";
}

export function buildTrueAge(args: {
  trueCreatedAt: number | null;
  keelSeenAt: number | null;
  creationSource: string | null;
  nowMs?: number;
}): V1TrueAge {
  const nowMs = args.nowMs ?? Date.now();
  const trueAgeHours =
    args.trueCreatedAt != null && args.trueCreatedAt > 0
      ? Math.max(0, (nowMs - args.trueCreatedAt) / 3_600_000)
      : null;
  const keelSeenAgeHours =
    args.keelSeenAt != null && args.keelSeenAt > 0
      ? Math.max(0, (nowMs - args.keelSeenAt) / 3_600_000)
      : null;
  const ageGapHours =
    trueAgeHours != null && keelSeenAgeHours != null
      ? Math.max(0, Math.round((trueAgeHours - keelSeenAgeHours) * 10) / 10)
      : null;

  let bucket: V1TrueAgeBucket = "unknown";
  if (trueAgeHours != null) {
    if (trueAgeHours < 1) bucket = "fresh_<1h";
    else if (trueAgeHours < 6) bucket = "young_1-6h";
    else if (trueAgeHours < 24) bucket = "day_6-24h";
    else if (trueAgeHours < 168) bucket = "week_1-7d";
    else bucket = "old_7d+";
  }

  return {
    trueCreatedAt: args.trueCreatedAt,
    trueAgeHours: trueAgeHours != null ? Math.round(trueAgeHours * 10) / 10 : null,
    keelSeenAt: args.keelSeenAt,
    keelSeenAgeHours: keelSeenAgeHours != null ? Math.round(keelSeenAgeHours * 10) / 10 : null,
    ageGapHours,
    creationSource: args.creationSource,
    bucket,
    label: formatAgeHours(trueAgeHours),
  };
}

export function summarizeDevProfile(d: Omit<V1DevProfile, "summary">): string {
  if (!d.devWallet && d.totalLaunches == null && d.devHoldPct == null) {
    return "Dev wallet not yet resolved";
  }
  const parts: string[] = [];
  if (d.devRuggedFlag) parts.push("RUGGED flag");
  if (d.priorChecked > 0) {
    parts.push(`${d.ruggedOrDead}/${d.priorChecked} prior died/rugged`);
    if (d.reached1m > 0) parts.push(`${d.reached1m} hit $1M+`);
    else if (d.reached100k > 0) parts.push(`${d.reached100k} hit $100K+`);
  } else if (d.totalLaunches != null) {
    parts.push(d.totalLaunches <= 1 ? "1st launch" : `${d.totalLaunches} total launches`);
  }
  if (d.serialLauncher) parts.push("serial launcher");
  if (d.devSoldOut === true) parts.push("dev holds 0%");
  else if (d.devHoldPct != null) parts.push(`dev holds ${d.devHoldPct.toFixed(1)}%`);
  return parts.length ? parts.join(" · ") : "Clean dev profile";
}

type RugcheckResp = {
  creator?: string | null;
  creatorBalance?: number | null;
  detectedAt?: string | null;
  rugged?: boolean | null;
  launchpad?: { name?: string | null; platform?: string | null } | null;
  token?: { supply?: number | null; decimals?: number | null } | null;
  creatorTokens?: { mint?: string; marketCap?: number | null; createdAt?: string | null }[] | null;
};

async function fetchRugcheck(mint: string): Promise<RugcheckResp | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), RUGCHECK_TIMEOUT_MS);
  try {
    const res = await fetch(`https://api.rugcheck.xyz/v1/tokens/${encodeURIComponent(mint)}/report`, {
      signal: ctrl.signal,
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as RugcheckResp;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}


type JupTokenV2Resp = {
  id?: string;
  dev?: string | null;
  launchpad?: string | null;
  holderCount?: number | null;
  organicScore?: number | null;
  firstPool?: { id?: string; createdAt?: string | null } | null;
  audit?: {
    devMints?: number | null;
    devMigrations?: number | null;
    devBalancePercentage?: number | null;
    topHoldersPercentage?: number | null;
    mintAuthorityDisabled?: boolean | null;
    freezeAuthorityDisabled?: boolean | null;
  } | null;
};

async function fetchJupiterTokenV2(db:AppDb,mint: string): Promise<JupTokenV2Resp | null> {
  const jupKey = process.env.JUPITER_API_KEY?.trim();
  const urls:{url:string;headers:Record<string,string>;keyed:boolean}[]=[{
    url:`https://lite-api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`,
    headers:{Accept:"application/json"},keyed:false}];
  if(jupKey)urls.push({url:`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(mint)}`,headers:{Accept:"application/json","x-api-key":jupKey},keyed:true});
  for (const target of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5_500);
    try {
      const res = await providerFetch(db,target.keyed?"jupiter":"jupiter_lite",target.url,{timeoutMs:5500,headers:target.headers,cache:"no-store",keyedFallback:target.keyed});
      if (!res.ok) continue;
      const arr = (await res.json()) as JupTokenV2Resp[];
      if (Array.isArray(arr)) {
        const hit = arr.find((item) => item?.id === mint) ?? arr[0];
        if (hit) return hit;
      }
    } catch {
      // try next
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

let lastBirdeyeHolderAt = 0;
type BirdeyeHolderSummary = { top10HoldPercent: number | null; totalHolders: number | null };

async function fetchBirdeyeHolders(db:AppDb,mint: string): Promise<BirdeyeHolderSummary | null> {
  const beKey = process.env.BIRDEYE_API_KEY?.trim();
  if (!beKey) return null;
  const now = Date.now();
  const wait = 1_100 - (now - lastBirdeyeHolderAt);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastBirdeyeHolderAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_500);
  try {
    const res = await providerFetch(db,"birdeye",
      `https://public-api.birdeye.so/defi/v3/token/holder?address=${encodeURIComponent(mint)}&limit=10`,
      {
        timeoutMs:5500,
        headers: { Accept: "application/json", "X-API-KEY": beKey, "x-chain": "solana" },
        cache: "no-store",
      },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as {
      data?: { top10_hold_percent?: unknown; total?: unknown; items?: { percentage?: unknown }[] };
    };
    const top10 = asNumber(body?.data?.top10_hold_percent);
    const total = asNumber(body?.data?.total);
    if (top10 == null && total == null) return null;
    return { top10HoldPercent: top10, totalHolders: total };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchDexPairCreatedAt(mint: string): Promise<number | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5_000);
  try {
    const res = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${encodeURIComponent(mint)}`, {
      signal: ctrl.signal,
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const arr = (await res.json()) as { pairCreatedAt?: number }[];
    if (!Array.isArray(arr) || !arr.length) return null;
    const times = arr.map((p) => Number(p.pairCreatedAt)).filter((t) => Number.isFinite(t) && t > 1_500_000_000_000);
    return times.length ? Math.min(...times) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parsePriorTokens(raw: unknown): V1PriorLaunch[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    .slice(0, 15)
    .map((x) => ({
      mint: String(x.mint ?? ""),
      symbol: x.symbol ? String(x.symbol) : null,
      mcapUsd: asNumber(x.mcapUsd),
      peakMcapUsd: asNumber(x.peakMcapUsd),
      createdAt: asNumber(x.createdAt),
      status: (["1m+", "100k+", "alive", "dead_or_rug", "unknown"].includes(String(x.status))
        ? String(x.status)
        : "unknown") as V1PriorLaunch["status"],
    }))
    .filter((x) => x.mint.length > 0);
}

/**
 * Ensures cached token_intel_v1 + dev_profiles_v1 exist for a mint (fetches free Rugcheck once if missing).
 */
export async function ensureV1TokenIntel(
  db: AppDb,
  mint: string,
  opts: { forceRefresh?: boolean; readOnly?: boolean } = {},
): Promise<{ trueAge: V1TrueAge; dev: V1DevProfile }> {
  // 1. Read existing cache + public.tokens baseline
  const [cachedRows, pubRows] = await Promise.all([
    asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT ti.mint, ti.true_created_at, ti.creation_source, ti.dev_wallet, ti.dev_hold_pct,
               ti.dev_sold_out, ti.dev_rugged_flag, ti.launchpad, ti.gmgn_creator_created,
               ti.gmgn_rug_ratio, ti.fetched_at,
               dp.total_launches, dp.prior_checked, dp.rugged_or_dead, dp.reached_100k, dp.reached_1m,
               dp.serial_launcher, dp.prior_tokens, dp.fetched_at AS dev_fetched_at
        FROM pipzo.token_intel_v1 ti
        LEFT JOIN pipzo.dev_profiles_v1 dp ON dp.dev_wallet = ti.dev_wallet
        WHERE ti.mint = ${mint}
        LIMIT 1
      `),
    ),
    asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT first_seen_at, pair_created_at, gmgn
        FROM public.tokens
        WHERE mint = ${mint}
        LIMIT 1
      `),
    ),
  ]);

  const pub = pubRows[0] ?? null;
  const gmgn = (pub?.gmgn && typeof pub.gmgn === "object" ? pub.gmgn : null) as Record<string, unknown> | null;
  const keelSeenAt = asDate(pub?.first_seen_at)?.getTime() ?? null;
  const pairCreatedMs = asDate(pub?.pair_created_at)?.getTime() ?? null;
  const gmgnCreatedS = asNumber(gmgn?.createdAt);
  const gmgnCreatedMs = gmgnCreatedS != null && gmgnCreatedS > 1_500_000_000 ? gmgnCreatedS * 1000 : null;
  const gmgnCreatorCreated = asNumber(gmgn?.creatorCreated);
  const gmgnRugRatio = asNumber(gmgn?.rugRatio);
  const gmgnDevHoldRate = asNumber(gmgn?.devHoldRate); // 0..1 fraction in gmgn

  const cached = cachedRows[0] ?? null;
  if (cached && (opts.readOnly || !opts.forceRefresh)) {
    const trueCreatedAt = asDate(cached.true_created_at)?.getTime() ?? gmgnCreatedMs ?? pairCreatedMs;
    const baseDev: Omit<V1DevProfile, "summary"> = {
      devWallet: cached.dev_wallet ? String(cached.dev_wallet) : null,
      totalLaunches: asNumber(cached.total_launches) ?? asNumber(cached.gmgn_creator_created) ?? gmgnCreatorCreated,
      priorChecked: asNumber(cached.prior_checked) ?? 0,
      ruggedOrDead: asNumber(cached.rugged_or_dead) ?? 0,
      reached100k: asNumber(cached.reached_100k) ?? 0,
      reached1m: asNumber(cached.reached_1m) ?? 0,
      serialLauncher: Boolean(cached.serial_launcher) || ((asNumber(cached.gmgn_creator_created) ?? gmgnCreatorCreated ?? 0) >= 5),
      devHoldPct: asNumber(cached.dev_hold_pct) ?? (gmgnDevHoldRate != null ? Math.round(gmgnDevHoldRate * 1000) / 10 : null),
      devSoldOut: cached.dev_sold_out == null ? (gmgnDevHoldRate != null ? gmgnDevHoldRate === 0 : null) : Boolean(cached.dev_sold_out),
      devRuggedFlag: Boolean(cached.dev_rugged_flag),
      gmgnRugRatio: asNumber(cached.gmgn_rug_ratio) ?? gmgnRugRatio,
      launchpad: cached.launchpad ? String(cached.launchpad) : (gmgn?.launchpad ? String(gmgn.launchpad) : null),
      priorTokens: parsePriorTokens(cached.prior_tokens),
      fetchedAt: asDate(cached.fetched_at)?.getTime() ?? null,
    };
    return {
      trueAge: buildTrueAge({
        trueCreatedAt,
        keelSeenAt,
        creationSource: cached.creation_source ? String(cached.creation_source) : null,
      }),
      dev: { ...baseDev, summary: summarizeDevProfile(baseDev) },
    };
  }

  if (opts.readOnly) {
    const baseDev: Omit<V1DevProfile, "summary"> = {
      devWallet: null, totalLaunches: gmgnCreatorCreated,
      priorChecked: 0, ruggedOrDead: 0, reached100k: 0, reached1m: 0,
      serialLauncher: (gmgnCreatorCreated ?? 0) >= 5,
      devHoldPct: gmgnDevHoldRate == null ? null : Math.round(gmgnDevHoldRate * 1000) / 10,
      devSoldOut: gmgnDevHoldRate == null ? null : gmgnDevHoldRate === 0,
      devRuggedFlag: false, gmgnRugRatio,
      launchpad: gmgn?.launchpad ? String(gmgn.launchpad) : null,
      priorTokens: [], fetchedAt: null,
    };
    return {
      trueAge: buildTrueAge({ trueCreatedAt: gmgnCreatedMs ?? pairCreatedMs, keelSeenAt,
        creationSource: gmgnCreatedMs != null ? "gmgn" : pairCreatedMs != null ? "pair_created_at" : null }),
      dev: { ...baseDev, summary: "Stored evidence only; no cached dev intelligence yet." },
    };
  }

  // 2. Live free fetch from Rugcheck + Jupiter Tokens v2 (+ Birdeye holders fallback) once per mint
  const [rc, jupV2] = await Promise.all([fetchRugcheck(mint), fetchJupiterTokenV2(db,mint)]);
  const rcDetectedMs = rc?.detectedAt ? Date.parse(rc.detectedAt) : NaN;
  const validRcDetected = Number.isFinite(rcDetectedMs) && rcDetectedMs > 1_500_000_000_000 ? rcDetectedMs : null;
  const jupCreatedMs = jupV2?.firstPool?.createdAt ? Date.parse(jupV2.firstPool.createdAt) : NaN;
  const validJupCreated = Number.isFinite(jupCreatedMs) && jupCreatedMs > 1_500_000_000_000 ? jupCreatedMs : null;

  let trueCreatedAt: number | null = null;
  let creationSource: string | null = null;
  const candidates: { ts: number; src: string }[] = [];
  if (gmgnCreatedMs != null) candidates.push({ ts: gmgnCreatedMs, src: "gmgn" });
  if (pairCreatedMs != null) candidates.push({ ts: pairCreatedMs, src: "dexscreener_db" });
  if (validRcDetected != null) candidates.push({ ts: validRcDetected, src: "rugcheck" });
  if (validJupCreated != null) candidates.push({ ts: validJupCreated, src: "jupiter_v2" });

  if (candidates.length === 0) {
    const dexMs = await fetchDexPairCreatedAt(mint);
    if (dexMs != null) candidates.push({ ts: dexMs, src: "dexscreener" });
  }
  if (candidates.length > 0) {
    candidates.sort((a, b) => a.ts - b.ts);
    trueCreatedAt = candidates[0].ts;
    creationSource = candidates[0].src;
  }

  const devWallet =
    rc?.creator && rc.creator.length >= 32
      ? rc.creator
      : jupV2?.dev && jupV2.dev.length >= 32
        ? jupV2.dev
        : null;
  const jupDevBalPct = asNumber(jupV2?.audit?.devBalancePercentage);
  let devHoldPct: number | null = null;
  if (rc?.creatorBalance != null && rc?.token?.supply && rc.token.supply > 0) {
    devHoldPct = Math.max(0, Math.min(100, Math.round((rc.creatorBalance / rc.token.supply) * 1000) / 10));
  } else if (gmgnDevHoldRate != null) {
    devHoldPct = Math.max(0, Math.min(100, Math.round(gmgnDevHoldRate * 1000) / 10));
  } else if (jupDevBalPct != null) {
    devHoldPct = Math.max(0, Math.min(100, Math.round(jupDevBalPct * 10) / 10));
  }
  const devSoldOut = devHoldPct != null ? devHoldPct === 0 : null;
  const devRuggedFlag = Boolean(rc?.rugged);
  const launchpad = rc?.launchpad?.name ?? jupV2?.launchpad ?? (gmgn?.launchpad ? String(gmgn.launchpad) : null);
  const jupDevMints = asNumber(jupV2?.audit?.devMints);
  const effectiveCreatorCreated = gmgnCreatorCreated ?? jupDevMints;
  const birdeyeHolders =
    asNumber(jupV2?.audit?.topHoldersPercentage) == null && asNumber(jupV2?.holderCount) == null
      ? await fetchBirdeyeHolders(db,mint)
      : null;

  await db.execute(sql`
    INSERT INTO pipzo.token_intel_v1 (
      mint, true_created_at, creation_source, dev_wallet, dev_hold_pct, dev_sold_out,
      dev_rugged_flag, launchpad, gmgn_creator_created, gmgn_rug_ratio, raw_json, fetched_at
    ) VALUES (
      ${mint},
      ${trueCreatedAt ? new Date(trueCreatedAt) : null},
      ${creationSource},
      ${devWallet},
      ${devHoldPct},
      ${devSoldOut},
      ${devRuggedFlag},
      ${launchpad},
      ${effectiveCreatorCreated != null ? Math.round(effectiveCreatorCreated) : null},
      ${gmgnRugRatio},
      ${rc || jupV2 || birdeyeHolders ? JSON.stringify({ creator: rc?.creator ?? jupV2?.dev ?? null, creatorBalance: rc?.creatorBalance ?? null, rugged: rc?.rugged ?? null, detectedAt: rc?.detectedAt ?? null, launchpad: rc?.launchpad ?? jupV2?.launchpad ?? null, creatorTokensCount: rc?.creatorTokens?.length ?? 0, jupAudit: jupV2 ? { devMints: jupV2.audit?.devMints ?? null, devMigrations: jupV2.audit?.devMigrations ?? null, devBalancePercentage: jupV2.audit?.devBalancePercentage ?? null, topHoldersPercentage: jupV2.audit?.topHoldersPercentage ?? null, organicScore: jupV2.organicScore ?? null, holderCount: jupV2.holderCount ?? null } : null, birdeyeHolders }) : null}::jsonb,
      NOW()
    )
    ON CONFLICT (mint) DO UPDATE SET
      true_created_at = COALESCE(EXCLUDED.true_created_at, pipzo.token_intel_v1.true_created_at),
      creation_source = COALESCE(EXCLUDED.creation_source, pipzo.token_intel_v1.creation_source),
      dev_wallet = COALESCE(EXCLUDED.dev_wallet, pipzo.token_intel_v1.dev_wallet),
      dev_hold_pct = COALESCE(EXCLUDED.dev_hold_pct, pipzo.token_intel_v1.dev_hold_pct),
      dev_sold_out = COALESCE(EXCLUDED.dev_sold_out, pipzo.token_intel_v1.dev_sold_out),
      dev_rugged_flag = EXCLUDED.dev_rugged_flag,
      launchpad = COALESCE(EXCLUDED.launchpad, pipzo.token_intel_v1.launchpad),
      gmgn_creator_created = COALESCE(EXCLUDED.gmgn_creator_created, pipzo.token_intel_v1.gmgn_creator_created),
      gmgn_rug_ratio = COALESCE(EXCLUDED.gmgn_rug_ratio, pipzo.token_intel_v1.gmgn_rug_ratio),
      raw_json = COALESCE(EXCLUDED.raw_json, pipzo.token_intel_v1.raw_json),
      fetched_at = NOW()
  `);

  // 3. Build & cache dev profile if devWallet is known
  let totalLaunches: number | null = effectiveCreatorCreated != null ? Math.round(effectiveCreatorCreated) : null;
  let priorChecked = 0;
  let ruggedOrDead = 0;
  let reached100k = 0;
  let reached1m = 0;
  let serialLauncher = (totalLaunches ?? 0) >= 5;
  let priorTokens: V1PriorLaunch[] = [];

  if (devWallet) {
    const existingDevRows = asRows<Record<string, unknown>>(
      await db.execute(sql`
        SELECT total_launches, prior_checked, rugged_or_dead, reached_100k, reached_1m, serial_launcher, prior_tokens, fetched_at
        FROM pipzo.dev_profiles_v1 WHERE dev_wallet = ${devWallet} LIMIT 1
      `),
    );
    const existingDev = existingDevRows[0] ?? null;
    const devFresh =
      existingDev &&
      !opts.forceRefresh &&
      Date.now() - (asDate(existingDev.fetched_at)?.getTime() ?? 0) < DEV_CACHE_TTL_MS;

    if (devFresh) {
      totalLaunches = asNumber(existingDev.total_launches) ?? totalLaunches;
      priorChecked = asNumber(existingDev.prior_checked) ?? 0;
      ruggedOrDead = asNumber(existingDev.rugged_or_dead) ?? 0;
      reached100k = asNumber(existingDev.reached_100k) ?? 0;
      reached1m = asNumber(existingDev.reached_1m) ?? 0;
      serialLauncher = Boolean(existingDev.serial_launcher);
      priorTokens = parsePriorTokens(existingDev.prior_tokens);
    } else {
      const rawPrior = (rc?.creatorTokens ?? []).filter((t) => t?.mint && t.mint !== mint).slice(0, 30);
      const priorMints = rawPrior.map((t) => String(t.mint));

      // Cross-reference prior mints in Keel DB for historical peak MC
      const keelPeaks = new Map<string, { symbol: string | null; peak: number | null }>();
      if (priorMints.length > 0) {
        const priorList = sql.join(priorMints.map((m) => sql`${m}`), sql`, `);
        const dbPeaks = asRows<Record<string, unknown>>(
          await db.execute(sql`
            SELECT t.mint, t.symbol, GREATEST(COALESCE(t.ath_mcap_usd, 0), COALESCE(l.peak_mcap_usd, 0), COALESCE(t.last_mcap_usd, 0)) AS peak_mc
            FROM public.tokens t
            LEFT JOIN public.conf80_locks l ON l.mint = t.mint
            WHERE t.mint IN (${priorList})
          `),
        );
        for (const r of dbPeaks) {
          keelPeaks.set(String(r.mint), {
            symbol: r.symbol ? String(r.symbol) : null,
            peak: asNumber(r.peak_mc),
          });
        }
      }

      for (const pt of rawPrior) {
        const pm = String(pt.mint);
        const curMc = asNumber(pt.marketCap);
        const kp = keelPeaks.get(pm);
        const bestMc = Math.max(curMc ?? 0, kp?.peak ?? 0) || null;
        const cMs = pt.createdAt ? Date.parse(pt.createdAt) : NaN;
        let status: V1PriorLaunch["status"] = "unknown";
        if (bestMc != null) {
          priorChecked++;
          if (bestMc >= 1_000_000) {
            reached1m++;
            reached100k++;
            status = "1m+";
          } else if (bestMc >= 100_000) {
            reached100k++;
            status = "100k+";
          } else if (bestMc < 10_000) {
            ruggedOrDead++;
            status = "dead_or_rug";
          } else {
            status = "alive";
          }
        }
        priorTokens.push({
          mint: pm,
          symbol: kp?.symbol ?? null,
          mcapUsd: curMc,
          peakMcapUsd: bestMc,
          createdAt: Number.isFinite(cMs) ? cMs : null,
          status,
        });
      }

      totalLaunches = Math.max(rawPrior.length + 1, gmgnCreatorCreated != null ? Math.round(gmgnCreatorCreated) : 0);
      serialLauncher = totalLaunches >= 5;

      await db.execute(sql`
        INSERT INTO pipzo.dev_profiles_v1 (
          dev_wallet, total_launches, prior_checked, rugged_or_dead, reached_100k, reached_1m,
          serial_launcher, prior_tokens, fetched_at
        ) VALUES (
          ${devWallet}, ${totalLaunches}, ${priorChecked}, ${ruggedOrDead}, ${reached100k}, ${reached1m},
          ${serialLauncher}, ${JSON.stringify(priorTokens.slice(0, 15))}::jsonb, NOW()
        )
        ON CONFLICT (dev_wallet) DO UPDATE SET
          total_launches = EXCLUDED.total_launches,
          prior_checked = EXCLUDED.prior_checked,
          rugged_or_dead = EXCLUDED.rugged_or_dead,
          reached_100k = EXCLUDED.reached_100k,
          reached_1m = EXCLUDED.reached_1m,
          serial_launcher = EXCLUDED.serial_launcher,
          prior_tokens = EXCLUDED.prior_tokens,
          fetched_at = NOW()
      `);
    }
  }

  const baseDev: Omit<V1DevProfile, "summary"> = {
    devWallet,
    totalLaunches,
    priorChecked,
    ruggedOrDead,
    reached100k,
    reached1m,
    serialLauncher,
    devHoldPct,
    devSoldOut,
    devRuggedFlag,
    gmgnRugRatio,
    launchpad,
    priorTokens: priorTokens.slice(0, 15),
    fetchedAt: Date.now(),
  };

  return {
    trueAge: buildTrueAge({ trueCreatedAt, keelSeenAt, creationSource }),
    dev: { ...baseDev, summary: summarizeDevProfile(baseDev) },
  };
}

/**
 * Fast pure-SQL batch loader for the /v1 feed (0 external network calls).
 */
export async function batchLoadCachedV1Intel(
  db: AppDb,
  mints: string[],
  nowMs = Date.now(),
): Promise<Map<string, { trueAge: V1TrueAge; dev: V1DevProfile }>> {
  const out = new Map<string, { trueAge: V1TrueAge; dev: V1DevProfile }>();
  if (!mints.length) return out;
  const mintList = sql.join(mints.map((m) => sql`${m}`), sql`, `);

  const rows = asRows<Record<string, unknown>>(
    await db.execute(sql`
      SELECT
        m.mint,
        t.first_seen_at,
        t.pair_created_at,
        t.gmgn,
        ti.true_created_at,
        ti.creation_source,
        ti.dev_wallet,
        ti.dev_hold_pct,
        ti.dev_sold_out,
        ti.dev_rugged_flag,
        ti.launchpad,
        ti.gmgn_creator_created,
        ti.gmgn_rug_ratio,
        ti.fetched_at,
        dp.total_launches,
        dp.prior_checked,
        dp.rugged_or_dead,
        dp.reached_100k,
        dp.reached_1m,
        dp.serial_launcher,
        dp.prior_tokens
      FROM unnest(ARRAY[${mintList}]::text[]) AS m(mint)
      LEFT JOIN public.tokens t ON t.mint = m.mint
      LEFT JOIN pipzo.token_intel_v1 ti ON ti.mint = m.mint
      LEFT JOIN pipzo.dev_profiles_v1 dp ON dp.dev_wallet = ti.dev_wallet
    `),
  );

  for (const r of rows) {
    const mint = String(r.mint);
    const gmgn = (r.gmgn && typeof r.gmgn === "object" ? r.gmgn : null) as Record<string, unknown> | null;
    const keelSeenAt = asDate(r.first_seen_at)?.getTime() ?? null;
    const pairCreatedMs = asDate(r.pair_created_at)?.getTime() ?? null;
    const gmgnCreatedS = asNumber(gmgn?.createdAt);
    const gmgnCreatedMs = gmgnCreatedS != null && gmgnCreatedS > 1_500_000_000 ? gmgnCreatedS * 1000 : null;
    const cachedCreatedMs = asDate(r.true_created_at)?.getTime() ?? null;

    const candidates: { ts: number; src: string }[] = [];
    if (cachedCreatedMs != null) candidates.push({ ts: cachedCreatedMs, src: String(r.creation_source ?? "cached") });
    if (gmgnCreatedMs != null) candidates.push({ ts: gmgnCreatedMs, src: "gmgn" });
    if (pairCreatedMs != null) candidates.push({ ts: pairCreatedMs, src: "dexscreener_db" });
    candidates.sort((a, b) => a.ts - b.ts);

    const trueAge = buildTrueAge({
      trueCreatedAt: candidates[0]?.ts ?? null,
      keelSeenAt,
      creationSource: candidates[0]?.src ?? null,
      nowMs,
    });

    const gmgnCC = asNumber(gmgn?.creatorCreated);
    const gmgnDH = asNumber(gmgn?.devHoldRate);
    const totalLaunches = asNumber(r.total_launches) ?? asNumber(r.gmgn_creator_created) ?? (gmgnCC != null ? Math.round(gmgnCC) : null);
    const devHoldPct = asNumber(r.dev_hold_pct) ?? (gmgnDH != null ? Math.round(gmgnDH * 1000) / 10 : null);

    const baseDev: Omit<V1DevProfile, "summary"> = {
      devWallet: r.dev_wallet ? String(r.dev_wallet) : null,
      totalLaunches,
      priorChecked: asNumber(r.prior_checked) ?? 0,
      ruggedOrDead: asNumber(r.rugged_or_dead) ?? 0,
      reached100k: asNumber(r.reached_100k) ?? 0,
      reached1m: asNumber(r.reached_1m) ?? 0,
      serialLauncher: Boolean(r.serial_launcher) || (totalLaunches != null && totalLaunches >= 5),
      devHoldPct,
      devSoldOut: r.dev_sold_out == null ? (devHoldPct != null ? devHoldPct === 0 : null) : Boolean(r.dev_sold_out),
      devRuggedFlag: Boolean(r.dev_rugged_flag),
      gmgnRugRatio: asNumber(r.gmgn_rug_ratio) ?? asNumber(gmgn?.rugRatio),
      launchpad: r.launchpad ? String(r.launchpad) : (gmgn?.launchpad ? String(gmgn.launchpad) : null),
      priorTokens: parsePriorTokens(r.prior_tokens),
      fetchedAt: asDate(r.fetched_at)?.getTime() ?? null,
    };

    out.set(mint, {
      trueAge,
      dev: { ...baseDev, summary: summarizeDevProfile(baseDev) },
    });
  }
  return out;
}
