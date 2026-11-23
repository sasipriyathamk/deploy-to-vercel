import type { AppDb } from "@/lib/db/index";
import { countProviderCalls, readCache, recordProviderCall, writeCache } from "@/lib/db/repo";
import { HttpError } from "@/lib/http";
import { buildConfidence } from "@/lib/logic/confidence";
import { decideT15, t5Signals, type MarketSnapshot } from "@/lib/logic/funnel";
import { junkReason } from "@/lib/logic/junk";
import { isSolanaAddress } from "@/lib/logic/address";
import { loadMarket, loadRug, mintAuthorities, type RugReport } from "@/lib/market";
import { metricsFromInfo, snapshot, type GmgnSnapshot } from "@/lib/gmgn/scores";
import { GmgnError, HOURLY_CAP, getState, gmgnGet } from "@/lib/gmgn/step";
import { launchpadFromMint, tokenFromDb } from "@/lib/tokens/table";
import { mcapFlags } from "@/lib/market-bands";
import { type GateRow, type LookupResponse, type TokenRow } from "@/lib/tokens/view";

/** Live lookups per hour across all visitors. Each costs at most 1 GMGN call. */
export const LOOKUPS_PER_HOUR = 15;
/** Lookups never push GMGN past the shared hourly cap; they skip GMGN when this few calls remain. */
export const GMGN_RESERVE = 5;
const CACHE_MS = 10 * 60_000;
const PER_IP_PER_MIN = 4;
const ipHits = new Map<string, number[]>();

export function ipAllowed(ip: string, now = Date.now()): boolean {
  const recent = (ipHits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= PER_IP_PER_MIN) {
    ipHits.set(ip, recent);
    return false;
  }
  recent.push(now);
  ipHits.set(ip, recent);
  if (ipHits.size > 5_000) ipHits.clear();
  return true;
}

export type GateInput = {
  mint: string;
  pairCount: number | null;
  liqUsd: number | null;
  mcapUsd: number | null;
  volH1: number | null;
  volM5: number | null;
  t5VolM5: number | null;
  buysM5: number | null;
  priceUsd: number | null;
  firstSeenPrice: number | null;
  confidence: number | null;
  honeypot: boolean | null;
};

const usd = (v: number | null) => (v == null ? "missing" : `$${Math.round(v).toLocaleString("en-US")}`);

/** The pipeline's gates (T0 junk + pair, T5 signals, T15 two-of-four promotion, conf > 80 lock), evaluated on one reading. */
export function evaluateGates(i: GateInput): GateRow[] {
  const junk = junkReason(i.mint);
  const snapLike = { liqUsd: i.liqUsd, buysM5: i.buysM5, mcapUsd: i.mcapUsd, pairCount: i.pairCount ?? 0 } as MarketSnapshot;
  const t5 = t5Signals(snapLike);
  const t15 = decideT15({
    liqUsd: i.liqUsd, volH1: i.volH1, volM5: i.volM5, t5VolM5: i.t5VolM5, buysM5: i.buysM5, buyersEstimate: null,
    priceUsd: i.priceUsd, mcapUsd: i.mcapUsd, firstSeenPrice: i.firstSeenPrice, firstSeenAt: null, now: new Date(), alreadyWatching: false,
  });
  const has = (k: string) => t15.hits.includes(k);
  return [
    { key: "junk", label: "Not a quote/denylisted mint", kind: "hard", pass: junk == null, detail: junk ?? "ok" },
    { key: "pair", label: "Has a DEX pair (T0/T5)", kind: "hard", pass: i.pairCount == null ? null : i.pairCount > 0, detail: `${i.pairCount ?? "?"} pair(s)` },
    { key: "honeypot", label: "Not a honeypot (GMGN)", kind: "hard", pass: i.honeypot == null ? null : !i.honeypot, detail: i.honeypot == null ? "unknown" : i.honeypot ? "honeypot" : "ok" },
    { key: "t15", label: "Promotion: 2 of 4 hits (T15)", kind: "promote", pass: t15.passed, detail: t15.hits.length ? t15.hits.join(", ") : "none" },
    { key: "liq3k", label: "Liquidity ≥ $3k", kind: "promote", pass: has("liq"), detail: usd(i.liqUsd) },
    { key: "vol", label: "1h volume ≥ $5k or rising", kind: "promote", pass: has("volume"), detail: usd(i.volH1) },
    { key: "buys", label: "≥ 10 buys in 5m", kind: "promote", pass: has("buys"), detail: i.buysM5 == null ? "missing" : String(i.buysM5) },
    { key: "alive", label: "Not crashed −95%", kind: "promote", pass: has("alive"), detail: has("alive") ? "ok" : "crashed" },
    { key: "liq1k", label: "T5: liquidity ≥ $1k", kind: "signal", pass: Boolean(t5.liqAtLeast1k), detail: usd(i.liqUsd) },
    { key: "buys5", label: "T5: ≥ 5 buys in 5m", kind: "signal", pass: Boolean(t5.buysAtLeast5), detail: i.buysM5 == null ? "missing" : String(i.buysM5) },
    { key: "band", label: "T5: MC $2k–$5M", kind: "signal", pass: Boolean(t5.mcapInBand), detail: usd(i.mcapUsd) },
    { key: "conf80", label: "Conf80 lock: confidence > 80", kind: "lock", pass: i.confidence == null ? null : i.confidence > 80, detail: i.confidence == null ? "no score" : String(i.confidence) },
  ];
}

const numOr = (v: unknown): number | null => {
  if (v == null) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

async function settle<T>(p: Promise<T>, notes: string[], label: string): Promise<T | null> {
  try {
    return await p;
  } catch (error) {
    notes.push(`${label} unavailable${error instanceof Error && /budget|rate/i.test(error.message) ? " (rate limited)" : ""}`);
    return null;
  }
}

async function gmgnInfo(db: AppDb, mint: string, notes: string[]): Promise<Record<string, unknown> | null> {
  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) {
    notes.push("GMGN key not set");
    return null;
  }
  const paused = Number(await getState(db, "paused_until"));
  if (Number.isFinite(paused) && paused > Date.now()) {
    notes.push("GMGN paused (429) — skipped");
    return null;
  }
  const used = await countProviderCalls(db, "gmgn", new Date(Date.now() - 3_600_000));
  if (HOURLY_CAP - used <= GMGN_RESERVE) {
    notes.push("GMGN hourly budget reserved for the pipeline — skipped");
    return null;
  }
  try {
    return await gmgnGet(db, key, "/v1/token/info", { chain: "sol", address: mint });
  } catch (error) {
    notes.push(error instanceof GmgnError && error.status === 429 ? "GMGN rate limited" : "GMGN has no data for this token");
    return null;
  }
}

async function liveLookup(db: AppDb, mint: string): Promise<LookupResponse> {
  const notes: string[] = [];
  const [snap, rug, auth, info] = await Promise.all([
    settle(loadMarket(db, mint, true), notes, "DEX market data"),
    settle<RugReport | null>(loadRug(db, mint), notes, "RugCheck"),
    settle(mintAuthorities(db, mint), notes, "Helius mint check"),
    gmgnInfo(db, mint, notes),
  ]);
  const mintRevoked = auth?.mintRevoked ?? rug?.mintRevoked ?? null;
  const freezeRevoked = auth?.freezeRevoked ?? rug?.freezeRevoked ?? null;
  const g: GmgnSnapshot | null = info ? snapshot(metricsFromInfo(info, { mintRevoked, freezeRevoked })) : null;
  const price = snap?.priceUsd ?? g?.priceUsd ?? null;
  const mcap = snap?.mcapUsd ?? g?.mcapUsd ?? null;
  const liq = snap?.liqUsd ?? g?.liqUsd ?? null;
  const now = new Date();
  // Same confidence the pipeline stamps at first alert: the reading is its own anchor.
  const conf = buildConfidence({
    now, firstAlertAt: now, lastPriceUsd: price, lastMcapUsd: mcap, firstAlertPriceUsd: price, firstAlertMcapUsd: mcap,
    athPriceUsd: price, athMcapUsd: mcap, liqUsd: liq, volM5: snap?.volM5 ?? null, volH1: snap?.volH1 ?? null, t5VolM5: null,
    topHolderPct: rug?.topHolderPct ?? null, mintRevoked, freezeRevoked, rugcheckNormalised: rug?.normalised ?? null, alertPath: null,
  });
  const hasData = price != null || mcap != null || (snap?.pairCount ?? 0) > 0;
  const metrics = g ? ({ ...g } as Record<string, unknown>) : mintRevoked != null || freezeRevoked != null ? { mintRenounced: mintRevoked, freezeRenounced: freezeRevoked } : null;
  const row: TokenRow = {
    mint,
    symbol: snap?.symbol ?? null,
    name: snap?.name ?? null,
    imageUrl: snap?.imageUrl ?? null,
    status: "live",
    createdAt: g?.createdAt ? new Date(g.createdAt * 1000).toISOString() : null,
    priceUsd: price,
    mcapUsd: mcap,
    entryMcapUsd: null,
    liqUsd: liq,
    volH1: snap?.volH1 ?? g?.volume1h ?? null,
    holders: g?.holderCount ?? null,
    confidence: hasData ? conf.confidence : null,
    confDelta: null,
    safety: g?.safety ?? null,
    momentum: g?.momentum ?? null,
    flow: g?.flow ?? null,
    gainPct: null,
    peakGainPct: null,
    drawdownPct: null,
    late: mcapFlags(mcap).late,
    conviction: mcapFlags(mcap).conviction,
    launchpad: g?.launchpad ?? launchpadFromMint(mint),
    gmgn: metrics,
    lock: null,
  };
  if (!hasData) notes.push("No market data found — not tradable or not indexed yet");
  const gates = evaluateGates({
    mint, pairCount: snap ? snap.pairCount : null, liqUsd: liq, mcapUsd: mcap, volH1: row.volH1, volM5: snap?.volM5 ?? null,
    t5VolM5: null, buysM5: snap?.buysM5 ?? null, priceUsd: price, firstSeenPrice: null, confidence: row.confidence, honeypot: g?.honeypot ?? null,
  });
  return { mint, source: "live", cached: false, observedAt: now.toISOString(), row, gates, reasons: hasData ? conf.reasons : [], notes };
}

/** DB first; otherwise a cached or rate-limited live score. Never writes to tokens / conf80_locks. */
export async function lookupToken(db: AppDb, input: string, ip: string): Promise<LookupResponse> {
  const mint = input.trim();
  if (!isSolanaAddress(mint)) throw new HttpError(400, "That is not a Solana token address.");
  const stored = await tokenFromDb(db, mint);
  if (stored) {
    const t = stored.raw;
    const reasons = Array.isArray(t.confidence_reasons) ? (t.confidence_reasons as string[]) : [];
    const gates = evaluateGates({
      mint, pairCount: numOr(t.pair_count), liqUsd: stored.row.liqUsd, mcapUsd: stored.row.mcapUsd, volH1: stored.row.volH1,
      volM5: numOr(t.last_vol_m5), t5VolM5: numOr(t.t5_vol_m5), buysM5: numOr(t.last_buys_m5), priceUsd: stored.row.priceUsd,
      firstSeenPrice: numOr(t.first_seen_price_usd), confidence: stored.row.confidence, honeypot: (stored.row.gmgn?.honeypot as boolean | null | undefined) ?? null,
    });
    return { mint, source: "db", cached: false, observedAt: new Date().toISOString(), row: stored.row, gates, reasons, notes: [`Pipeline status: ${stored.row.status}`] };
  }
  const key = `lookup:v1:${mint}`;
  const hit = await readCache<LookupResponse>(db, key, CACHE_MS);
  if (hit) return { ...hit, cached: true };
  if (junkReason(mint)) {
    const gates = evaluateGates({ mint, pairCount: null, liqUsd: null, mcapUsd: null, volH1: null, volM5: null, t5VolM5: null, buysM5: null, priceUsd: null, firstSeenPrice: null, confidence: null, honeypot: null });
    return { mint, source: "live", cached: false, observedAt: new Date().toISOString(), row: emptyRow(mint), gates, reasons: [], notes: ["Quote or denylisted mint — the pipeline never scores it"] };
  }
  if (!ipAllowed(ip)) throw new HttpError(429, "Too many lookups — wait a minute.");
  const used = await countProviderCalls(db, "lookup", new Date(Date.now() - 3_600_000));
  if (used >= LOOKUPS_PER_HOUR) throw new HttpError(429, `Live lookup limit (${LOOKUPS_PER_HOUR}/hour) reached — try again later.`);
  await recordProviderCall(db, "lookup", 200);
  const result = await liveLookup(db, mint);
  await writeCache(db, key, result).catch(() => undefined);
  return result;
}

function emptyRow(mint: string): TokenRow {
  return {
    mint, symbol: null, name: null, imageUrl: null, status: "live", createdAt: null, priceUsd: null, mcapUsd: null, entryMcapUsd: null,
    liqUsd: null, volH1: null, holders: null, confidence: null, confDelta: null, safety: null, momentum: null, flow: null, gainPct: null,
    peakGainPct: null, drawdownPct: null, late: false, conviction: false, launchpad: null, gmgn: null, lock: null,
  };
}
