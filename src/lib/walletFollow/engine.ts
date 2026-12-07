import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asNumber, asRows } from "@/lib/db/rows";
import { countProviderCalls, enqueueJob, enqueueMintJobIfAbsent, getToken, insertTokenIfNew, recordProviderCall } from "@/lib/db/repo";
import { getDexSnapshots, getJupiterPrices, loadRug, mintAuthorities, redactSecrets, type RugReport } from "@/lib/market";
import { getState, gmgnGet, HOURLY_CAP } from "@/lib/gmgn/step";
import { metricsFromInfo, snapshot, type GmgnSnapshot } from "@/lib/gmgn/scores";
import { buildConfidence } from "@/lib/logic/confidence";
import type { MarketSnapshot } from "@/lib/logic/funnel";
import { WALLET_FOLLOW_CONFIG as CFG } from "@/lib/walletFollow/config";
import { behaviorGate, parseTx, WSOL, type WfTrade } from "@/lib/walletFollow/parse";
import { flushNtfyAlerts } from "@/lib/alerts/ntfy";
import { MAX_MCAP_USD } from "@/lib/market-bands";

/**
 * Wallet-follow pipeline. Own tables (wallet_follow_*), own budgets, own route.
 * Reads Keel helpers (market/rug/GMGN/confidence) but never writes Keel tables.
 */

export type WfRun = {
  version: string;
  wallets: number;
  heliusCalls: number;
  txs: number;
  trades: number;
  buys: number;
  sells: number;
  tokensTouched: number;
  archived: number;
  rejected: number;
  pending: number;
  candidates: number;
  confluence: number;
  checked: number;
  passed: number;
  survivorsChecked: number;
  survivors: number;
  survivorsKeel80: number;
  handedToKeel: number;
  labelledInKeel: number;
  failedChecks: number;
  marketRefreshed: number;
  gmgnCalls: number;
  solUsd: number | null;
  notes: string[];
  ms: number;
};

type Row = Record<string, unknown>;
const num = (v: unknown) => asNumber(v);
const t = (v: unknown) => (v == null ? null : new Date(String(v)).getTime());

async function solPrice(db: AppDb, notes: string[]): Promise<number | null> {
  try {
    const p = (await getJupiterPrices(db, [WSOL])).get(WSOL)?.priceUsd;
    if (p && p > 1) return p;
  } catch { notes.push("Jupiter SOL price failed"); }
  try {
    const p = (await getDexSnapshots(db, [WSOL])).get(WSOL)?.priceUsd;
    if (p && p > 1) return p;
  } catch { notes.push("DexScreener SOL price failed"); }
  return null;
}

function heliusKey(): string | null {
  return process.env.KEEL_HELIUS_API_KEY?.trim() || process.env.HELIUS_API_KEY?.trim() || null;
}

async function ingest(db: AppDb, w: Row, solUsd: number, deadline: number, run: WfRun): Promise<string[]> {
  const address = String(w.address);
  const paused = t(w.paused_until);
  if (paused && paused > Date.now()) { run.notes.push("Helius paused after 429"); return []; }
  const key = heliusKey();
  if (!key) { run.notes.push("No Helius key"); return []; }
  let used = await countProviderCalls(db, "wf_helius", new Date(Date.now() - 3_600_000));
  const cursor = (w.cursor_sig as string | null) ?? null;
  const txs: unknown[] = [];
  let before: string | null = null;
  let newest: string | null = null;
  let reached = cursor == null;
  for (let page = 0; page < CFG.heliusPagesPerRun; page += 1) {
    if (used >= CFG.heliusCallsPerHour) { run.notes.push("Helius hourly sub-budget used"); break; }
    if (Date.now() + 15_000 > deadline) break;
    const q = new URLSearchParams({ "api-key": key, limit: String(CFG.heliusPageLimit) });
    if (before) q.set("before", before);
    if (cursor) q.set("until", cursor);
    let status = 0;
    let body: unknown = null;
    try {
      const res = await fetch(`https://api-mainnet.helius-rpc.com/v0/addresses/${address}/transactions?${q}`, { cache: "no-store", signal: AbortSignal.timeout(12_000) });
      status = res.status;
      body = res.ok ? await res.json() : null;
    } catch (error) {
      run.notes.push(`Helius fetch failed: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 80)}`);
    } finally {
      used += 1;
      run.heliusCalls += 1;
      await recordProviderCall(db, "wf_helius", status).catch(() => undefined);
    }
    if (status === 429) {
      await db.execute(sql`UPDATE wallet_follow_wallets SET paused_until = now() + (${CFG.heliusPauseMsOn429} * interval '1 millisecond') WHERE address = ${address}`);
      run.notes.push("Helius 429 — paused 10m");
      break;
    }
    if (!Array.isArray(body)) break;
    if (page === 0) newest = (body[0] as { signature?: string } | undefined)?.signature ?? null;
    txs.push(...body);
    if (body.length < CFG.heliusPageLimit) { reached = true; break; }
    if (cursor == null) break; // first run: one page is enough, then follow forward
    before = (body[body.length - 1] as { signature?: string }).signature ?? null;
    if (!before) break;
  }
  if (!reached && cursor) run.notes.push("Cursor gap: more txs than this run's page cap (older ones skipped)");
  run.txs += txs.length;
  const trades: WfTrade[] = txs.flatMap((tx) => parseTx(tx, address, solUsd));
  run.trades += trades.length;
  run.buys += trades.filter((x) => x.side === "buy").length;
  run.sells += trades.filter((x) => x.side === "sell").length;
  if (trades.length) {
    const payload = JSON.stringify(trades.map((x) => ({ ...x, blockTime: x.blockTime.toISOString() })));
    await db.execute(sql`INSERT INTO wallet_follow_buys (signature, wallet, mint, side, sol, usd, token_amount, price_usd, block_time)
      SELECT v.signature, v.wallet, v.mint, v.side, v.sol, v.usd, v."tokenAmount", v."priceUsd", v."blockTime"
      FROM jsonb_to_recordset(${payload}::jsonb) AS v(signature text, wallet text, mint text, side text, sol float8, usd float8, "tokenAmount" float8, "priceUsd" float8, "blockTime" timestamptz)
      ON CONFLICT DO NOTHING`);
  }
  if (newest) await db.execute(sql`UPDATE wallet_follow_wallets SET cursor_sig = ${newest} WHERE address = ${address}`);
  return [...new Set(trades.map((x) => x.mint))];
}

async function aggregate(db: AppDb, wallet: string, mints: string[]): Promise<void> {
  if (!mints.length) return;
  const list = JSON.stringify(mints);
  await db.execute(sql`INSERT INTO wallet_follow_tokens (wallet, mint, first_buy_at, first_buy_sol, first_buy_usd, entry_price_usd, entry_mcap_usd,
      total_buy_sol, total_sell_sol, buy_count, sell_count, adds_ok, bought_tokens, sold_tokens, last_buy_at, last_sell_at, updated_at)
    SELECT wallet, mint,
      min(block_time) FILTER (WHERE side = 'buy'),
      (array_agg(sol ORDER BY block_time) FILTER (WHERE side = 'buy'))[1],
      (array_agg(usd ORDER BY block_time) FILTER (WHERE side = 'buy'))[1],
      (array_agg(price_usd ORDER BY block_time) FILTER (WHERE side = 'buy'))[1],
      (array_agg(price_usd ORDER BY block_time) FILTER (WHERE side = 'buy'))[1] * ${CFG.assumedSupply},
      coalesce(sum(sol) FILTER (WHERE side = 'buy'), 0), coalesce(sum(sol) FILTER (WHERE side = 'sell'), 0),
      count(*) FILTER (WHERE side = 'buy'), count(*) FILTER (WHERE side = 'sell'),
      count(*) FILTER (WHERE side = 'buy' AND rn > 1 AND first_px > 0 AND price_usd <= first_px * ${1 + CFG.addMaxChasePct / 100}),
      coalesce(sum(token_amount) FILTER (WHERE side = 'buy'), 0), coalesce(sum(token_amount) FILTER (WHERE side = 'sell'), 0),
      max(block_time) FILTER (WHERE side = 'buy'), max(block_time) FILTER (WHERE side = 'sell'), now()
    FROM (SELECT b.*, first_value(price_usd) OVER (PARTITION BY mint ORDER BY (side <> 'buy'), block_time) AS first_px,
        row_number() OVER (PARTITION BY mint, side ORDER BY block_time) AS rn
      FROM wallet_follow_buys b
      WHERE wallet = ${wallet} AND mint IN (SELECT jsonb_array_elements_text(${list}::jsonb))) x
    GROUP BY wallet, mint
    HAVING count(*) FILTER (WHERE side = 'buy') > 0
    ON CONFLICT (wallet, mint) DO UPDATE SET
      first_buy_at = EXCLUDED.first_buy_at, first_buy_sol = EXCLUDED.first_buy_sol, first_buy_usd = EXCLUDED.first_buy_usd,
      entry_price_usd = EXCLUDED.entry_price_usd,
      entry_mcap_usd = CASE WHEN wallet_follow_tokens.market_at IS NULL THEN EXCLUDED.entry_mcap_usd ELSE wallet_follow_tokens.entry_mcap_usd END,
      total_buy_sol = EXCLUDED.total_buy_sol, total_sell_sol = EXCLUDED.total_sell_sol,
      buy_count = EXCLUDED.buy_count, sell_count = EXCLUDED.sell_count, adds_ok = EXCLUDED.adds_ok,
      bought_tokens = EXCLUDED.bought_tokens, sold_tokens = EXCLUDED.sold_tokens,
      last_buy_at = EXCLUDED.last_buy_at, last_sell_at = EXCLUDED.last_sell_at, updated_at = now()`);
}

async function archiveAndGate(db: AppDb, run: WfRun): Promise<void> {
  const archived = asRows<{ n: number }>(await db.execute(sql`WITH a AS (
      UPDATE wallet_follow_tokens SET archived = true, stage = 'archived',
        reason = ${`MC at buy < $${CFG.archiveBelowMcapUsd / 1000}k`}, updated_at = now()
      WHERE stage = 'new' AND entry_mcap_usd IS NOT NULL AND entry_mcap_usd < ${CFG.archiveBelowMcapUsd}
      RETURNING 1) SELECT count(*)::int AS n FROM a`));
  run.archived += Number(archived[0]?.n ?? 0);
  const rows = asRows<Row>(await db.execute(sql`SELECT mint, wallet, first_buy_sol, total_buy_sol, buy_count, adds_ok, bought_tokens, sold_tokens, first_buy_at, last_sell_at, stage
    FROM wallet_follow_tokens
    WHERE archived = false AND checks IS NULL AND (stage IN ('new', 'pending')
      OR (stage = 'rejected' AND candidate_at IS NULL AND updated_at > now() - interval '15 minutes'))
    LIMIT 3000`));
  const now = Date.now();
  const updates = rows.map((r) => {
    const g = behaviorGate({
      first_buy_sol: num(r.first_buy_sol), total_buy_sol: num(r.total_buy_sol), buy_count: Number(r.buy_count ?? 0), adds_ok: Number(r.adds_ok ?? 0),
      bought_tokens: num(r.bought_tokens), sold_tokens: num(r.sold_tokens),
      first_buy_at: r.first_buy_at as string, last_sell_at: r.last_sell_at as string | null,
    }, now);
    if (g.stage === "candidate") run.candidates += 1;
    else if (g.stage === "pending") run.pending += 1;
    else run.rejected += 1;
    return { wallet: r.wallet, mint: r.mint, stage: g.stage, reason: g.reason, labels: g.labels };
  });
  for (let i = 0; i < updates.length; i += 500) {
    const chunk = JSON.stringify(updates.slice(i, i + 500));
    await db.execute(sql`UPDATE wallet_follow_tokens w SET stage = v.stage, reason = v.reason, labels = v.labels,
        candidate_at = CASE WHEN v.stage = 'candidate' THEN coalesce(w.candidate_at, now()) ELSE w.candidate_at END
      FROM jsonb_to_recordset(${chunk}::jsonb) AS v(wallet text, mint text, stage text, reason text, labels jsonb)
      WHERE w.wallet = v.wallet AND w.mint = v.mint`);
  }
}

async function gmgnInfo(db: AppDb, mint: string, run: WfRun, perRunCap: number = CFG.gmgnPerRun): Promise<Record<string, unknown> | null> {
  const key = process.env.GMGN_API_KEY?.trim();
  if (!key) return null;
  if (run.gmgnCalls >= perRunCap) return null;
  const paused = Number(await getState(db, "paused_until"));
  if (Number.isFinite(paused) && paused > Date.now()) return null;
  const since = new Date(Date.now() - 3_600_000);
  const [mine, all] = await Promise.all([countProviderCalls(db, "wf_gmgn", since), countProviderCalls(db, "gmgn", since)]);
  if (mine >= CFG.gmgnCallsPerHour || HOURLY_CAP - all <= CFG.gmgnGlobalReserve) return null;
  run.gmgnCalls += 1;
  await recordProviderCall(db, "wf_gmgn", 200).catch(() => undefined);
  try {
    return await gmgnGet(db, key, "/v1/token/info", { chain: "sol", address: mint });
  } catch {
    return null;
  }
}

async function jupVerified(mint: string): Promise<boolean | null> {
  try {
    const res = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`, { cache: "no-store", signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const body = (await res.json()) as { id?: string; isVerified?: boolean; tags?: string[] }[];
    const hit = Array.isArray(body) ? body.find((x) => x.id === mint) : null;
    if (!hit) return false;
    return Boolean(hit.isVerified || hit.tags?.includes("verified") || hit.tags?.includes("strict"));
  } catch {
    return null;
  }
}

type Checks = {
  rug: number | null;
  topHolderPct: number | null;
  mintRevoked: boolean | null;
  freezeRevoked: boolean | null;
  honeypot: boolean | null;
  devRugRatio: number | null;
  creatorCreated: number | null;
  devHoldRate: number | null;
  smartDegen: number | null;
  renowned: number | null;
  change5m: number | null;
  jupVerified: boolean | null;
  safety: number | null;
  momentum: number | null;
  flow: number | null;
  fails: string[];
  labels: string[];
};

const isPumpCurve = (dexId: string | null | undefined) => dexId == null || /pump\.?fun$|^pumpfun/i.test(dexId) || dexId === "pumpfun";

async function runChecks(db: AppDb, mint: string, snap: MarketSnapshot | undefined, run: WfRun): Promise<Checks & { g: GmgnSnapshot | null }> {
  const [rug, auth, info] = await Promise.all([
    loadRug(db, mint).catch(() => null as RugReport | null),
    mintAuthorities(db, mint).catch(() => ({ mintRevoked: null, freezeRevoked: null })),
    gmgnInfo(db, mint, run),
  ]);
  const mintRevoked = auth.mintRevoked ?? rug?.mintRevoked ?? null;
  const freezeRevoked = auth.freezeRevoked ?? rug?.freezeRevoked ?? null;
  const g = info ? snapshot(metricsFromInfo(info, { mintRevoked, freezeRevoked })) : null;
  const graduated = snap?.dexId ? !isPumpCurve(snap.dexId) : false;
  const fails: string[] = [];
  const labels: string[] = [];
  if (g?.honeypot) fails.push("Honeypot");
  if (mintRevoked === false) fails.push("Mint authority open");
  if (freezeRevoked === false) fails.push("Freeze authority open");
  if (rug?.normalised != null && rug.normalised > CFG.rugcheckRejectAbove) fails.push(`RugCheck risk ${Math.round(rug.normalised)}`);
  if (g?.rugRatio != null && g.rugRatio > CFG.devRugRatioReject) fails.push(`Dev rugged ${Math.round(g.rugRatio * 100)}% before`);
  if (graduated && (snap?.liqUsd ?? 0) < CFG.graduatedMinLiqUsd) fails.push("Graduated, no liquidity");
  if (mintRevoked && freezeRevoked) labels.push("Mint+Freeze ✓");
  if (g?.creatorCreated != null && g.creatorCreated > CFG.serialDevLabel) labels.push(`Serial dev ${g.creatorCreated}`);
  if (g?.devHoldRate === 0) labels.push("Dev sold");
  if (g?.smartDegen) labels.push(`SM ${g.smartDegen}`);
  if (g?.renowned) labels.push(`KOL ${g.renowned}`);
  let jv: boolean | null = null;
  if (graduated) {
    jv = await jupVerified(mint);
    if (jv) labels.push("JUP verified");
  }
  return {
    rug: rug?.normalised ?? null, topHolderPct: rug?.topHolderPct ?? null, mintRevoked, freezeRevoked,
    honeypot: g?.honeypot ?? null, devRugRatio: g?.rugRatio ?? null, creatorCreated: g?.creatorCreated ?? null,
    devHoldRate: g?.devHoldRate ?? null, smartDegen: g?.smartDegen ?? null, renowned: g?.renowned ?? null,
    change5m: g?.change5m ?? null, jupVerified: jv, safety: g?.safety ?? null, momentum: g?.momentum ?? null, flow: g?.flow ?? null,
    fails, labels, g,
  };
}

function marketLabels(r: { entry: number | null; peak: number | null; current: number | null; snap?: MarketSnapshot; holders: number | null; prevHolders: number | null; firstBuyAt: number | null }): string[] {
  const out: string[] = [];
  const X = CFG.exitPlan;
  const [lo, hi] = CFG.sweetSpotMcapUsd;
  if (r.entry != null && r.entry >= lo && r.entry <= hi) out.push("Sweet spot $15–30k");
  if (r.entry && r.peak) {
    const peakGain = (r.peak / r.entry - 1) * 100;
    if (peakGain >= X.tp2Pct) out.push(`TP2 +${X.tp2Pct}% hit`);
    else if (peakGain >= X.tp1Pct) out.push(`TP1 +${X.tp1Pct}–${X.tp1HighPct}% hit`);
  }
  if (r.entry && r.current) {
    const gain = (r.current / r.entry - 1) * 100;
    if (gain <= X.hardStopPct) out.push(`Hard stop ${X.hardStopPct}%`);
    else if (gain <= X.stopPct) out.push(`Stop ${X.stopPct}%`);
  }
  if (r.firstBuyAt != null) {
    const age = Date.now() - r.firstBuyAt;
    if (age >= X.hardCapMs) out.push("Stale (>60m)");
    else if (age >= X.maxHoldMs) out.push("Past 30m max hold");
  }
  const s = r.snap;
  if (s?.buysM5 != null && s.buysM5 >= CFG.earlyMomentumBuysM5) out.push(`Early momentum ${s.buysM5} buys/5m`);
  if (r.holders != null && r.prevHolders != null && r.holders > r.prevHolders) out.push(`Holders ↑ ${r.holders - r.prevHolders}`);
  if (s?.liqUsd && r.current) out.push(`Liq/MC ${Math.round((s.liqUsd / r.current) * 100)}%`);
  if (s?.dexId) out.push(isPumpCurve(s.dexId) ? "Pump curve" : "Graduated");
  return out;
}

async function marketAndChecks(db: AppDb, run: WfRun, deadline: number): Promise<void> {
  const rows = asRows<Row>(await db.execute(sql`SELECT * FROM wallet_follow_tokens
    WHERE archived = false AND stage IN ('candidate', 'confluence', 'passed')
      AND first_buy_at > now() - (${CFG.trackForMs} * interval '1 millisecond')
    ORDER BY (stage = 'candidate') DESC, first_buy_at DESC
    LIMIT ${CFG.dexBatchesPerRun * 30}`));
  if (!rows.length) return;
  const snaps = new Map<string, MarketSnapshot>();
  for (let i = 0; i < rows.length; i += 30) {
    if (Date.now() + 8_000 > deadline) break;
    try {
      const got = await getDexSnapshots(db, rows.slice(i, i + 30).map((r) => String(r.mint)));
      for (const [k, v] of got) snaps.set(k, v);
    } catch (error) {
      run.notes.push(`DexScreener: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 60)}`);
      break;
    }
  }
  const now = Date.now();
  let checksLeft = CFG.checksPerRun;
  const updates: Row[] = [];
  for (const r of rows) {
    const mint = String(r.mint);
    const snap = snaps.get(mint);
    const hasMarket = snap != null && (snap.mcapUsd != null || snap.pairCount > 0);
    let stage = String(r.stage);
    let reason = (r.reason as string | null) ?? null;
    let checks = (r.checks as Checks | null) ?? null;
    let entry = num(r.entry_mcap_usd);
    const entryPrice = num(r.entry_price_usd);
    let current = num(r.current_mcap_usd);
    let peak = num(r.peak_mcap_usd);
    let peakAt = r.peak_at as string | null;
    let holders = num(r.holders);
    let prevHolders = num(r.prev_holders);
    let safety = num(r.safety), momentum = num(r.momentum), flow = num(r.flow);
    if (hasMarket && snap?.mcapUsd) {
      if (r.market_at == null && snap.priceUsd && entryPrice) entry = entryPrice * (snap.mcapUsd / snap.priceUsd); // real supply
      current = snap.mcapUsd;
      if (peak == null || current > peak) { peak = Math.max(current, entry ?? 0); peakAt = new Date().toISOString(); }
    }
    const candidateAt = t(r.candidate_at) ?? now;
    if (stage === "candidate") {
      const crowd = (snap?.buysM5 ?? 0) >= CFG.minBuysM5 || (snap?.buysH1 ?? 0) >= CFG.minBuysH1;
      if (crowd) { stage = "confluence"; run.confluence += 1; }
      else if (now - candidateAt > CFG.confluenceMaxWaitMs) { stage = "rejected"; reason = hasMarket ? "No crowd followed in 30m" : "No market data in 30m"; run.rejected += 1; }
    }
    if (stage === "confluence" && !checks && checksLeft > 0 && Date.now() + 6_000 < deadline) {
      checksLeft -= 1;
      const c = await runChecks(db, mint, snap, run);
      const { g, ...stored } = c;
      checks = stored;
      run.checked += 1;
      if (g?.holderCount != null) { prevHolders = holders; holders = Math.round(g.holderCount); }
      safety = c.safety; momentum = c.momentum; flow = c.flow;
      if (c.fails.length) { stage = "rejected"; reason = c.fails.join(", "); run.failedChecks += 1; }
      else { stage = "passed"; run.passed += 1; }
    }
    const gate = behaviorGate({
      first_buy_sol: num(r.first_buy_sol), total_buy_sol: num(r.total_buy_sol), buy_count: Number(r.buy_count ?? 0), adds_ok: Number(r.adds_ok ?? 0),
      bought_tokens: num(r.bought_tokens), sold_tokens: num(r.sold_tokens), first_buy_at: r.first_buy_at as string, last_sell_at: r.last_sell_at as string | null,
    }, now);
    const labels = [...gate.labels, ...marketLabels({ entry, peak, current, snap, holders, prevHolders, firstBuyAt: t(r.first_buy_at) }), ...(checks?.labels ?? [])];
    let confidence = num(r.confidence);
    if (hasMarket && (stage === "passed" || stage === "confluence")) {
      const ratio = entry && entryPrice ? entryPrice / entry : null;
      const conf = buildConfidence({
        now: new Date(), firstAlertAt: r.first_buy_at ? new Date(String(r.first_buy_at)) : null,
        lastPriceUsd: snap?.priceUsd ?? null, lastMcapUsd: current, firstAlertPriceUsd: entryPrice, firstAlertMcapUsd: entry,
        athPriceUsd: peak && ratio ? peak * ratio : null, athMcapUsd: peak, liqUsd: snap?.liqUsd ?? null,
        volM5: snap?.volM5 ?? null, volH1: snap?.volH1 ?? null, t5VolM5: null, topHolderPct: checks?.topHolderPct ?? null,
        mintRevoked: checks?.mintRevoked ?? null, freezeRevoked: checks?.freezeRevoked ?? null, rugcheckNormalised: checks?.rug ?? null, alertPath: null,
      });
      confidence = conf.confidence;
    }
    const gain = entry && current ? (current / entry - 1) * 100 : null;
    const peakGain = entry && peak ? (peak / entry - 1) * 100 : null;
    const dd = peak && current ? (current / peak - 1) * 100 : null;
    if (hasMarket) run.marketRefreshed += 1;
    updates.push({
      wallet: r.wallet, mint, stage, reason, labels, checks, entry, current, peak, peak_at: peakAt, gain, peak_gain: peakGain, dd,
      liq: snap?.liqUsd ?? num(r.liq_usd), holders, prev_holders: prevHolders, buys_m5: snap?.buysM5 ?? num(r.buys_m5),
      dex_id: snap?.dexId ?? (r.dex_id as string | null), symbol: snap?.symbol ?? (r.symbol as string | null), name: snap?.name ?? (r.name as string | null),
      confidence, safety, momentum, flow, market: hasMarket, checked: checks != null && r.checks == null,
    });
  }
  const payload = JSON.stringify(updates);
  await db.execute(sql`UPDATE wallet_follow_tokens w SET stage = v.stage, reason = v.reason, labels = v.labels, checks = v.checks,
      entry_mcap_usd = v.entry, current_mcap_usd = v.current, peak_mcap_usd = v.peak, peak_at = v.peak_at,
      gain_pct = v.gain, peak_gain_pct = v.peak_gain, drawdown_pct = v.dd, liq_usd = v.liq, holders = v.holders, prev_holders = v.prev_holders,
      buys_m5 = v.buys_m5, dex_id = v.dex_id, symbol = v.symbol, name = v.name, confidence = v.confidence, safety = v.safety,
      momentum = v.momentum, flow = v.flow,
      market_at = CASE WHEN v.market THEN now() ELSE w.market_at END,
      checked_at = CASE WHEN v.checked THEN now() ELSE w.checked_at END, updated_at = now()
    FROM jsonb_to_recordset(${payload}::jsonb) AS v(wallet text, mint text, stage text, reason text, labels jsonb, checks jsonb,
      entry float8, current float8, peak float8, peak_at timestamptz, gain float8, peak_gain float8, dd float8, liq float8,
      holders int, prev_holders int, buys_m5 int, dex_id text, symbol text, name text, confidence int, safety int, momentum int, flow int,
      market boolean, checked boolean)
    WHERE w.wallet = v.wallet AND w.mint = v.mint`);
}

/**
 * Survivors: tokens he bought (gate passed or not, MC >= archive cutoff) still alive 30m+ after his buy.
 * Slow cadence, own columns (sv_*), Keel confidence + GMGN sub-scores within the wf GMGN sub-budget.
 */
async function survivorStep(db: AppDb, run: WfRun, deadline: number): Promise<void> {
  const S = CFG.survivor;
  if (Date.now() + 10_000 > deadline) return;
  const rows = asRows<Row>(await db.execute(sql`SELECT * FROM wallet_follow_tokens
    WHERE archived = false AND coalesce(reason, '') NOT LIKE 'MEV%'
      AND coalesce(entry_mcap_usd, 0) >= ${CFG.archiveBelowMcapUsd}
      AND first_buy_at < now() - (${S.minAgeMs} * interval '1 millisecond')
      AND first_buy_at > now() - (${S.maxAgeMs} * interval '1 millisecond')
      AND (sv_checked_at IS NULL OR sv_checked_at < now() - (${S.recheckMs} * interval '1 millisecond'))
    ORDER BY survivor DESC, sv_checked_at NULLS FIRST, first_buy_at DESC
    LIMIT ${S.perRun}`));
  if (!rows.length) return;
  const snaps = new Map<string, MarketSnapshot>();
  for (let i = 0; i < rows.length; i += 30) {
    if (Date.now() + 8_000 > deadline) break;
    try {
      for (const [k, v] of await getDexSnapshots(db, rows.slice(i, i + 30).map((r) => String(r.mint)))) snaps.set(k, v);
    } catch {
      run.notes.push("Survivor DexScreener batch failed");
      break;
    }
  }
  const updates: Row[] = [];
  for (const r of rows) {
    const mint = String(r.mint);
    const snap = snaps.get(mint);
    if (!snap) continue;
    run.survivorsChecked += 1;
    const entry = num(r.entry_mcap_usd);
    const entryPrice = num(r.entry_price_usd);
    const mcap = snap.mcapUsd ?? null;
    const prevPeak = num(r.sv_peak_mcap_usd) ?? num(r.peak_mcap_usd);
    const peak = mcap == null ? prevPeak : Math.max(mcap, prevPeak ?? 0);
    const graduated = snap.dexId ? !isPumpCurve(snap.dexId) : false;
    const alive = mcap != null && mcap >= S.floorMcapUsd && ((entry != null && mcap >= entry) || mcap >= S.minMcapUsd);
    const crowd = (snap.buysM5 ?? 0) >= S.minBuysM5 || (snap.buysH1 ?? 0) >= S.minBuysH1;
    const liqOk = !graduated || (snap.liqUsd ?? 0) >= CFG.graduatedMinLiqUsd;
    let survivor = alive && crowd && liqOk;
    let svReason = survivor ? "Alive after his exit" : !alive ? "MC below entry and < $15k" : !crowd ? "Buyers stopped" : "Graduated, no liquidity";
    const labels: string[] = [];
    let safety = num(r.sv_safety), momentum = num(r.sv_momentum), flow = num(r.sv_flow);
    let checks = (r.checks as Checks | null) ?? null;
    let gmgnAt = r.sv_gmgn_at as string | null;
    if (survivor && Date.now() + 6_000 < deadline) {
      const gmgnDue = gmgnAt == null || Date.now() - new Date(gmgnAt).getTime() > S.gmgnEveryMs;
      if (gmgnDue || !checks) {
        const info = gmgnDue ? await gmgnInfo(db, mint, run, CFG.gmgnPerRun + S.gmgnPerRun) : null;
        const [rug, auth] = await Promise.all([
          loadRug(db, mint).catch(() => null as RugReport | null),
          mintAuthorities(db, mint).catch(() => ({ mintRevoked: null, freezeRevoked: null })),
        ]);
        const mintRevoked = auth.mintRevoked ?? rug?.mintRevoked ?? null;
        const freezeRevoked = auth.freezeRevoked ?? rug?.freezeRevoked ?? null;
        const g = info ? snapshot(metricsFromInfo(info, { mintRevoked, freezeRevoked })) : null;
        if (g) { safety = g.safety; momentum = g.momentum; flow = g.flow; gmgnAt = new Date().toISOString(); }
        checks = {
          ...(checks ?? { fails: [], labels: [] } as unknown as Checks),
          rug: rug?.normalised ?? checks?.rug ?? null, topHolderPct: rug?.topHolderPct ?? checks?.topHolderPct ?? null,
          mintRevoked, freezeRevoked, honeypot: g?.honeypot ?? checks?.honeypot ?? null,
        };
      }
      const hard = checks?.honeypot ? "Honeypot" : checks?.mintRevoked === false ? "Mint authority open" : checks?.freezeRevoked === false ? "Freeze authority open" : null;
      if (hard) { survivor = false; svReason = hard; }
    }
    let confidence: number | null = null;
    if (mcap != null) {
      const ratio = entry && entryPrice ? entryPrice / entry : null;
      confidence = buildConfidence({
        now: new Date(), firstAlertAt: r.first_buy_at ? new Date(String(r.first_buy_at)) : null,
        lastPriceUsd: snap.priceUsd ?? null, lastMcapUsd: mcap, firstAlertPriceUsd: entryPrice, firstAlertMcapUsd: entry,
        athPriceUsd: peak && ratio ? peak * ratio : null, athMcapUsd: peak, liqUsd: snap.liqUsd ?? null,
        volM5: snap.volM5 ?? null, volH1: snap.volH1 ?? null, t5VolM5: null, topHolderPct: checks?.topHolderPct ?? null,
        mintRevoked: checks?.mintRevoked ?? null, freezeRevoked: checks?.freezeRevoked ?? null, rugcheckNormalised: checks?.rug ?? null, alertPath: null,
      }).confidence;
    }
    if (survivor) {
      run.survivors += 1;
      labels.push("Survivor");
      if (confidence != null && confidence >= S.keelHighConfidence) { labels.push("Keel 80+"); run.survivorsKeel80 += 1; }
      if (entry != null && entry >= CFG.sweetSpotMcapUsd[0] && entry <= CFG.sweetSpotMcapUsd[1]) labels.push("Sweet spot $15–30k");
      if (graduated) labels.push("Graduated");
      const ex = Number(r.bought_tokens ?? 0) > 0 && Number(r.sold_tokens ?? 0) >= Number(r.bought_tokens) * CFG.exitedFraction;
      if (ex) labels.push("Wallet exited");
      if ((snap.buysM5 ?? 0) >= CFG.earlyMomentumBuysM5) labels.push(`Momentum ${snap.buysM5} buys/5m`);
    }
    updates.push({
      wallet: r.wallet, mint, survivor, reason: svReason, mcap, peak, gain: entry && mcap ? (mcap / entry - 1) * 100 : null,
      liq: snap.liqUsd ?? null, buys: snap.buysM5 ?? null, confidence, safety, momentum, flow, labels, checks, gmgn_at: gmgnAt,
      symbol: snap.symbol ?? (r.symbol as string | null),
    });
  }
  if (!updates.length) return;
  await db.execute(sql`UPDATE wallet_follow_tokens w SET survivor = v.survivor,
      survivor_at = CASE WHEN v.survivor THEN coalesce(w.survivor_at, now()) ELSE w.survivor_at END,
      sv_checked_at = now(), sv_reason = v.reason, sv_mcap_usd = v.mcap, sv_peak_mcap_usd = v.peak, sv_gain_pct = v.gain,
      sv_liq_usd = v.liq, sv_buys_m5 = v.buys, sv_confidence = v.confidence, sv_safety = v.safety, sv_momentum = v.momentum,
      sv_flow = v.flow, sv_labels = v.labels, sv_gmgn_at = v.gmgn_at,
      checks = CASE WHEN w.stage IN ('candidate', 'confluence') THEN w.checks ELSE coalesce(v.checks, w.checks) END, symbol = coalesce(w.symbol, v.symbol)
    FROM jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) AS v(wallet text, mint text, survivor boolean, reason text, mcap float8,
      peak float8, gain float8, liq float8, buys int, confidence int, safety int, momentum int, flow int, labels jsonb, checks jsonb,
      gmgn_at timestamptz, symbol text)
    WHERE w.wallet = v.wallet AND w.mint = v.mint`);
}

/**
 * Continuation into the main Keel pipeline: survivors whose Keel confidence (same buildConfidence) is 80+
 * are inserted exactly like Keel's own discovery (status 'seen' + enrich_t0), so Keel's normal gates,
 * conf80 locks and sig-v1 signals decide the rest. Existing Keel tokens only get the label.
 * Touches shared tables only via: tokens (insert-if-new + source_label), pipeline_jobs (one enrich_t0).
 * Dedupe: keel_handoff_at is set once; below-80 survivors are retried on the survivor cadence.
 */
async function handoffToKeel(db: AppDb, run: WfRun): Promise<void> {
  const S = CFG.survivor;
  const rows = asRows<Row>(await db.execute(sql`SELECT w.wallet, w.mint, w.first_buy_at, w.first_buy_sol,
      (SELECT b.signature FROM wallet_follow_buys b WHERE b.wallet = w.wallet AND b.mint = w.mint AND b.side = 'buy' ORDER BY b.block_time LIMIT 1) AS first_sig
    FROM wallet_follow_tokens w
    WHERE w.survivor = true AND w.keel_handoff_at IS NULL AND w.sv_confidence >= ${S.keelHighConfidence}
      AND (COALESCE(w.sv_mcap_usd, w.current_mcap_usd, w.entry_mcap_usd) IS NULL
           OR COALESCE(w.sv_mcap_usd, w.current_mcap_usd, w.entry_mcap_usd) <= ${MAX_MCAP_USD})
    ORDER BY w.sv_confidence DESC LIMIT ${S.handoffPerRun}`));
  for (const r of rows) {
    const mint = String(r.mint);
    const firstBuyAt = r.first_buy_at ? new Date(String(r.first_buy_at)) : null;
    const created = await insertTokenIfNew(db, {
      mint,
      status: "seen",
      score: 50,
      firstSeenAt: new Date(),
      sniperBuyTx: (r.first_sig as string | null) ?? null,
      sniperBuyAt: firstBuyAt,
      sniperBuySol: num(r.first_buy_sol),
      sniperWallet: String(r.wallet),
    });
    if (created) await enqueueMintJobIfAbsent(db, "enrich_t0", mint);
    else {
      const existing = await getToken(db, mint);
      if (existing?.status === "seen" && existing.lastCheckedAt == null) {
        await enqueueMintJobIfAbsent(db, "enrich_t0", mint);
      }
    }
    await db.execute(sql`UPDATE tokens SET source_label = ${S.handoffLabel} WHERE mint = ${mint} AND source_label IS NULL`);
    await db.execute(sql`UPDATE wallet_follow_tokens SET keel_handoff = ${created ? "inserted" : "labelled"}, keel_handoff_at = now()
      WHERE wallet = ${r.wallet as string} AND mint = ${mint}`);
    if (created) run.handedToKeel += 1;
    else run.labelledInKeel += 1;
  }
}

/** One wallet-follow tick. Never throws; always records its result on the wallet row. */
export async function runWalletFollow(db: AppDb, startedAt = Date.now()): Promise<WfRun> {
  const deadline = startedAt + CFG.runBudgetMs;
  const run: WfRun = {
    version: CFG.version, wallets: 0, heliusCalls: 0, txs: 0, trades: 0, buys: 0, sells: 0, tokensTouched: 0, archived: 0, rejected: 0,
    pending: 0, candidates: 0, confluence: 0, checked: 0, passed: 0, survivorsChecked: 0, survivors: 0, survivorsKeel80: 0, handedToKeel: 0, labelledInKeel: 0, failedChecks: 0, marketRefreshed: 0, gmgnCalls: 0, solUsd: null, notes: [], ms: 0,
  };
  const step = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (error) {
      run.notes.push(`${name} failed: ${redactSecrets(error instanceof Error ? error.message : "error").slice(0, 120)}`);
      console.warn(`[wallet-follow] ${name}`, redactSecrets(error instanceof Error ? error.message : "error"));
    }
  };
  let wallets: Row[] = [];
  await step("load", async () => { wallets = asRows<Row>(await db.execute(sql`SELECT * FROM wallet_follow_wallets WHERE enabled = true`)); });
  run.wallets = wallets.length;
  await step("ingest", async () => {
    run.solUsd = await solPrice(db, run.notes);
    if (!run.solUsd) { run.notes.push("No SOL price — ingest skipped"); return; }
    for (const w of wallets) {
      const mints = await ingest(db, w, run.solUsd, deadline, run);
      run.tokensTouched += mints.length;
      for (let i = 0; i < mints.length; i += 200) await aggregate(db, String(w.address), mints.slice(i, i + 200));
    }
  });
  await step("gate", () => archiveAndGate(db, run));
  await step("market", () => marketAndChecks(db, run, deadline));
  await step("survivors", () => survivorStep(db, run, deadline));
  await step("handoff", () => handoffToKeel(db, run));
  await step("ntfy", async () => { await flushNtfyAlerts(db); });
  run.ms = Date.now() - startedAt;
  await step("record", async () => {
    await db.execute(sql`UPDATE wallet_follow_wallets SET last_scan_at = now(), last_result = ${JSON.stringify(run)}::jsonb WHERE enabled = true`);
  });
  return run;
}

export const WF_STAGES = ["passed", "confluence", "candidate", "pending", "rejected", "archived"] as const;
export type WfView = "passed" | "survivors" | "candidates" | "archived" | "rejected" | "all";

export async function listWalletFollow(db: AppDb, view: WfView = "passed", limit = 200) {
  const lim = Math.max(1, Math.min(500, limit));
  const where =
    view === "passed" ? sql`archived = false AND stage = 'passed'`
      : view === "survivors" ? sql`survivor = true`
      : view === "candidates" ? sql`archived = false AND stage IN ('pending', 'candidate', 'confluence')`
        : view === "archived" ? sql`archived = true`
          : view === "rejected" ? sql`archived = false AND stage = 'rejected'`
            : sql`true`;
  const [tokens, counts, wallets] = await Promise.all([
    db.execute(sql`SELECT mint, wallet, symbol, name, first_buy_at, first_buy_sol, total_buy_sol, total_sell_sol, buy_count, sell_count,
        bought_tokens, sold_tokens, last_sell_at, entry_mcap_usd, current_mcap_usd, peak_mcap_usd, gain_pct, peak_gain_pct, drawdown_pct,
        liq_usd, holders, buys_m5, dex_id, stage, archived, reason, labels, confidence, safety, momentum, flow, checks, market_at, updated_at,
        survivor, survivor_at, keel_handoff, keel_handoff_at, sv_checked_at, sv_mcap_usd, sv_peak_mcap_usd, sv_gain_pct, sv_liq_usd, sv_buys_m5, sv_confidence, sv_safety, sv_momentum, sv_flow, sv_labels, sv_reason
      FROM wallet_follow_tokens WHERE ${where}
        AND (COALESCE(current_mcap_usd, sv_mcap_usd, entry_mcap_usd) IS NULL
             OR COALESCE(current_mcap_usd, sv_mcap_usd, entry_mcap_usd) <= ${MAX_MCAP_USD})
      ORDER BY ${view === "passed" ? sql`confidence DESC NULLS LAST, first_buy_at DESC` : view === "survivors" ? sql`sv_confidence DESC NULLS LAST, sv_gain_pct DESC NULLS LAST` : sql`first_buy_at DESC NULLS LAST`}
      LIMIT ${lim}`),
    db.execute(sql`SELECT CASE WHEN archived THEN 'archived' ELSE stage END AS stage, count(*)::int AS n FROM wallet_follow_tokens GROUP BY 1`),
    db.execute(sql`SELECT address, label, last_scan_at, last_result FROM wallet_follow_wallets`),
  ]);
  const sv = asRows<{ n: number }>(await db.execute(sql`SELECT count(*)::int AS n FROM wallet_follow_tokens WHERE survivor = true`));
  const byStage: Record<string, number> = {};
  for (const r of asRows<{ stage: string; n: number }>(counts)) byStage[r.stage] = Number(r.n);
  byStage.survivors = Number(sv[0]?.n ?? 0);
  return { version: CFG.version, view, counts: byStage, wallets: asRows<Row>(wallets), tokens: asRows<Row>(tokens) };
}
