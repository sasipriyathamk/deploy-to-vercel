/**
 * Keelo run: one pass over open positions (exits first, so cash frees up), the watchlist, then new Keel Intel entries.
 * PAPER only. Idempotency: a pipeline_runs('keelo') lease (one run at a time, at most one per KEELO.minGapSec),
 * keelo_positions.mint UNIQUE (one position per token, ever), keelo_trades (position_id, kind) UNIQUE (each exit once),
 * and closing sells only apply to a position that is still open.
 */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { getDexSnapshots } from "@/lib/market";
import { supplyOf } from "@/lib/live/step";
import { NTFY_SERVER, ntfyTopic } from "@/lib/alerts/ntfy";
import { INTEL_FROZEN_CONF_OK } from "@/lib/intel/gate";
import {
  KEELO, affordable, classify, exitStep, firstLook, targetFor, watchStep,
  type Candidate, type Market, type Sell, type Tier,
} from "./rules";

export type PriceFn = (mints: string[]) => Promise<Map<string, Market & { symbol?: string | null }>>;

export function dexPrices(db: AppDb): PriceFn {
  return async (mints) => {
    const out = new Map<string, Market & { symbol?: string | null }>();
    for (let i = 0; i < mints.length; i += 30) {
      let snaps: Awaited<ReturnType<typeof getDexSnapshots>>;
      try {
        snaps = await getDexSnapshots(db, mints.slice(i, i + 30));
      } catch {
        continue; // whole chain failed: these mints simply have no price this run (no action on them)
      }
      for (const [mint, s] of snaps) {
        const price = s.priceUsd != null && s.priceUsd > 0 ? s.priceUsd : null;
        const sup = price != null ? supplyOf(mint, s.mcapUsd ?? null, price) : null;
        out.set(mint, {
          price,
          mcap: s.mcapUsd ?? (price != null && sup != null ? price * sup : null),
          liq: s.liqUsd ?? null,
          at: s.observedAt ? Date.parse(s.observedAt) : null,
          symbol: s.symbol ?? null,
        });
      }
    }
    return out;
  };
}

/** Lease: only one run at a time, and a new run only if the last started >= minGap ago. A run stuck > 3 min is re-claimable. */
export async function tryKeeloLease(db: AppDb, gapSec: number = KEELO.minGapSec): Promise<boolean> {
  const rows = asRows<{ route: string }>(await db.execute(sql`INSERT INTO pipeline_runs (route, started_at, finished_at)
    VALUES ('keelo', now(), NULL)
    ON CONFLICT (route) DO UPDATE SET started_at = now(), finished_at = NULL
    WHERE (pipeline_runs.finished_at IS NOT NULL AND pipeline_runs.started_at <= now() - make_interval(secs => ${gapSec}))
       OR pipeline_runs.started_at < now() - interval '3 minutes'
    RETURNING route`));
  return rows.length > 0;
}

export async function releaseKeeloLease(db: AppDb): Promise<void> {
  await db.execute(sql`UPDATE pipeline_runs SET finished_at = now() WHERE route = 'keelo'`);
}

export async function keeloCash(db: AppDb): Promise<number> {
  const r = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT COALESCE(sum(CASE WHEN side = 'sell' THEN usd ELSE -usd END), 0) AS net FROM keelo_trades`))[0];
  return KEELO.bankroll + (asNumber(r?.net) ?? 0);
}

type Note = { kind: "buy" | "sell"; symbol: string; text: string; mint: string };

async function notify(notes: Note[]): Promise<void> {
  const topic = ntfyTopic();
  if (process.env.KEELO_NTFY !== "1" || !topic) return;
  for (const n of notes.slice(0, 5)) {
    try {
      await fetch(NTFY_SERVER, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic, title: `Keelo · ${n.kind === "buy" ? "BUY" : "SELL"} $${n.symbol}`, message: `${n.text}\nPaper trade.`, priority: 3, tags: [n.kind === "buy" ? "money_with_wings" : "moneybag"], click: `https://gmgn.ai/sol/token/${n.mint}` }),
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      // best effort
    }
  }
}

const fmt = (v: number | null | undefined) => (v == null ? "?" : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : `$${Math.round(v / 1000)}K`);

async function buy(db: AppDb, args: { mint: string; symbol: string | null; tier: Tier; reason: string; size: number; m: Market; now: Date }): Promise<boolean> {
  const fill = args.m.price! * (1 + KEELO.slip);
  const qty = args.size / fill;
  const target = targetFor(args.m.mcap);
  return db.transaction(async (tx) => {
    const ins = asRows<{ id: string | number }>(await tx.execute(sql`
      INSERT INTO keelo_positions (mint, symbol, tier, entry_reason, opened_at, cost_usd, entry_price_usd, entry_mcap_usd, target_x,
        qty_initial, qty_open, peak_price_usd, peak_mcap_usd, last_price_usd, last_mcap_usd, last_liq_usd, last_price_at)
      VALUES (${args.mint}, ${args.symbol}, ${args.tier}, ${args.reason}, ${args.now}, ${args.size}, ${fill}, ${args.m.mcap}, ${target},
        ${qty}, ${qty}, ${args.m.price}, ${args.m.mcap}, ${args.m.price}, ${args.m.mcap}, ${args.m.liq}, ${new Date(args.m.at!)})
      ON CONFLICT (mint) DO NOTHING RETURNING id`));
    const id = ins[0]?.id;
    if (id == null) return false;
    await tx.execute(sql`INSERT INTO keelo_trades (position_id, mint, side, kind, usd, qty, price_usd, mcap_usd, x, reason, at)
      VALUES (${id}, ${args.mint}, 'buy', 'buy', ${args.size}, ${qty}, ${fill}, ${args.m.mcap}, 1, ${args.reason}, ${args.now})`);
    return true;
  });
}

async function applySells(db: AppDb, posId: string | number, mint: string, entryPrice: number, sells: Sell[], mcap: number | null, now: Date): Promise<{ ok: boolean; proceeds: number }> {
  let proceeds = 0;
  let ok = true;
  await db.transaction(async (tx) => {
    for (const s of sells) {
      const fill = s.price * (1 - KEELO.slip);
      const usd = s.qty * fill;
      const final = s.kind !== "tp1" && s.kind !== "tp2";
      const t = asRows<{ id: unknown }>(await tx.execute(sql`INSERT INTO keelo_trades (position_id, mint, side, kind, usd, qty, price_usd, mcap_usd, x, reason, at)
        VALUES (${posId}, ${mint}, 'sell', ${s.kind}, ${usd}, ${s.qty}, ${fill}, ${s.price > 0 ? mcap : 0}, ${s.price / entryPrice}, ${s.reason}, ${now})
        ON CONFLICT (position_id, kind) DO NOTHING RETURNING id`));
      if (t.length === 0) throw new Error("keelo: duplicate sell");
      const u = asRows<{ id: unknown }>(await tx.execute(sql`UPDATE keelo_positions SET
          qty_open = CASE WHEN ${final} THEN 0 ELSE GREATEST(qty_open - ${s.qty}, 0) END,
          proceeds_usd = proceeds_usd + ${usd},
          tp1_done = tp1_done OR ${s.kind === "tp1"},
          tp2_done = tp2_done OR ${s.kind === "tp2"},
          status = CASE WHEN ${final} THEN 'closed' ELSE status END,
          closed_at = CASE WHEN ${final} THEN ${now}::timestamptz ELSE closed_at END,
          close_reason = CASE WHEN ${final} THEN ${s.kind} ELSE close_reason END
        WHERE id = ${posId} AND status = 'open' RETURNING id`));
      if (u.length === 0) throw new Error("keelo: position already closed");
      proceeds += usd;
    }
  }).catch((e: unknown) => {
    proceeds = 0;
    ok = false;
    if (!(e instanceof Error && e.message.startsWith("keelo:"))) throw e;
  });
  return { ok, proceeds };
}

export type KeeloSummary = { skipped?: string; cash?: number; exits: number; buys: number; watching: number; newWatch: number; newSkip: number; expired: number; waits: number; priced: number; notes: string[] };

export async function runKeelo(db: AppDb, opts: { nowMs?: number; prices?: PriceFn; gapSec?: number } = {}): Promise<KeeloSummary> {
  const sum: KeeloSummary = { exits: 0, buys: 0, watching: 0, newWatch: 0, newSkip: 0, expired: 0, waits: 0, priced: 0, notes: [] };
  if (!(await tryKeeloLease(db, opts.gapSec))) return { ...sum, skipped: "another Keelo run is active or ran < 4.5 min ago" };
  const runId = asRows<{ id: unknown }>(await db.execute(sql`INSERT INTO keelo_runs DEFAULT VALUES RETURNING id`))[0]?.id;
  const notes: Note[] = [];
  try {
    const nowMs = opts.nowMs ?? Date.now();
    const now = new Date(nowMs);
    const prices = opts.prices ?? dexPrices(db);

    const positions = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM keelo_positions WHERE status = 'open'`));
    const watching = asRows<Record<string, unknown>>(await db.execute(sql`SELECT * FROM keelo_watchlist WHERE status = 'watching'`));
    const fresh = asRows<Record<string, unknown>>(await db.execute(sql`
      SELECT e.mint, e.entry_at, e.entry_mcap_usd, e.snapshot, t.pair_created_at, t.gmgn, t.symbol
      FROM intel_entries e
      LEFT JOIN multi_intel m ON m.mint = e.mint
      LEFT JOIN tokens t ON t.mint = e.mint
      WHERE e.excluded_at IS NULL AND ${INTEL_FROZEN_CONF_OK} AND (e.entry_source = 'lock' OR m.wallet_count >= 2)
        AND e.entry_at > ${new Date(nowMs - KEELO.lookbackMin * 60_000)}
        AND NOT EXISTS (SELECT 1 FROM keelo_watchlist w WHERE w.mint = e.mint)
        AND NOT EXISTS (SELECT 1 FROM keelo_positions p WHERE p.mint = e.mint)
      ORDER BY e.entry_at`));
    const mints = [...new Set([...positions, ...watching, ...fresh].map((r) => String(r.mint)))];
    const px = mints.length ? await prices(mints) : new Map();
    sum.priced = [...px.values()].filter((m) => m.price != null).length;
    let cash = await keeloCash(db);
    let openCount = positions.length;
    const none: Market = { price: null, mcap: null, liq: null, at: null };

    // 1. Exits
    for (const p of positions) {
      const mint = String(p.mint);
      const m = px.get(mint) ?? none;
      // Price provider outage (nothing priced at all this run): never count it towards the "price vanished = rug" timer.
      if (m.price == null && sum.priced === 0) continue;
      const entryPrice = asNumber(p.entry_price_usd)!;
      const res = exitStep({
        entryPrice, entryMcap: asNumber(p.entry_mcap_usd), targetX: asNumber(p.target_x)!, qtyInitial: asNumber(p.qty_initial)!,
        qtyOpen: asNumber(p.qty_open)!, peakPrice: asNumber(p.peak_price_usd)!, tp1Done: p.tp1_done === true, tp2Done: p.tp2_done === true,
        openedAtMs: asDate(p.opened_at)!.getTime(), missingSinceMs: asDate(p.missing_since)?.getTime() ?? null,
      }, m, nowMs, m.liq);
      const newPeak = res.peakPrice > asNumber(p.peak_price_usd)!;
      await db.execute(sql`UPDATE keelo_positions SET peak_price_usd = GREATEST(peak_price_usd, ${res.peakPrice}),
          peak_mcap_usd = CASE WHEN ${newPeak} THEN ${m.mcap} ELSE peak_mcap_usd END,
          missing_since = ${res.missingSinceMs != null ? new Date(res.missingSinceMs) : null},
          last_price_usd = COALESCE(${m.price}, last_price_usd), last_mcap_usd = COALESCE(${m.mcap}, last_mcap_usd),
          last_liq_usd = COALESCE(${m.liq}, last_liq_usd), last_price_at = COALESCE(${m.at != null ? new Date(m.at) : null}, last_price_at)
        WHERE id = ${p.id as string} AND status = 'open'`);
      if (res.sells.length === 0) continue;
      const { ok, proceeds: got } = await applySells(db, p.id as string, mint, entryPrice, res.sells, m.mcap, now);
      if (ok) {
        cash += got;
        sum.exits += res.sells.length;
        if (res.sells.some((s) => !["tp1", "tp2"].includes(s.kind))) openCount -= 1;
        for (const s of res.sells) notes.push({ kind: "sell", mint, symbol: String(p.symbol ?? mint.slice(0, 5)), text: `${s.reason}. MC ${fmt(m.mcap)}.` });
      }
    }

    // 2. Watchlist
    for (const w of watching) {
      const mint = String(w.mint);
      const m = px.get(mint) ?? none;
      const step = watchStep({
        tier: w.tier as Tier, createdAtMs: asDate(w.created_at)!.getTime(), refPrice: asNumber(w.ref_price_usd)!, refLiq: asNumber(w.ref_liq_usd),
        low: asNumber(w.low_price_usd)!, lastPrice: asNumber(w.last_price_usd), watchSize: asNumber(asJson<Record<string, unknown>>(w.facts)?.watchSize) ?? 10,
      }, m, nowMs);
      const seen = m.price != null && m.at != null && nowMs - m.at <= KEELO.staleMs;
      if (step.action === "buy") {
        const size = affordable(step.size, cash);
        if (size != null && openCount < KEELO.maxOpen && (await buy(db, { mint, symbol: (px.get(mint)?.symbol as string) ?? null, tier: w.tier as Tier, reason: `watch → ${step.reason}`, size, m, now }))) {
          cash -= size; openCount += 1; sum.buys += 1;
          await db.execute(sql`UPDATE keelo_watchlist SET status = 'bought', closed_at = ${now}, close_reason = ${step.reason} WHERE mint = ${mint}`);
          notes.push({ kind: "buy", mint, symbol: String(px.get(mint)?.symbol ?? mint.slice(0, 5)), text: `$${size} (${w.tier}) ${step.reason}. MC ${fmt(m.mcap)}.` });
          continue;
        }
        await db.execute(sql`UPDATE keelo_watchlist SET reason = ${size == null ? "trigger hit but cash under $10" : "trigger hit but max open positions"} WHERE mint = ${mint}`);
        continue;
      }
      if (step.action === "expire" || step.action === "broke_down") {
        sum.expired += 1;
        await db.execute(sql`UPDATE keelo_watchlist SET status = ${step.action === "expire" ? "expired" : "broke_down"}, closed_at = ${now}, close_reason = ${step.reason} WHERE mint = ${mint}`);
        continue;
      }
      sum.watching += 1;
      if (seen) {
        await db.execute(sql`UPDATE keelo_watchlist SET checks = checks + 1, last_seen_at = ${now}, reason = ${step.reason},
          low_price_usd = LEAST(low_price_usd, ${m.price}), high_price_usd = GREATEST(high_price_usd, ${m.price}),
          last_price_usd = ${m.price}, last_mcap_usd = ${m.mcap} WHERE mint = ${mint}`);
      } else {
        await db.execute(sql`UPDATE keelo_watchlist SET reason = ${step.reason} WHERE mint = ${mint}`);
      }
    }

    // 3. New Keel Intel entries
    for (const r of fresh) {
      const mint = String(r.mint);
      const snap = asJson<Record<string, unknown>>(r.snapshot) ?? {};
      const g = asJson<Record<string, unknown>>(r.gmgn) ?? {};
      const entryAtMs = asDate(r.entry_at)!.getTime();
      const pairAt = asDate(r.pair_created_at)?.getTime() ?? null;
      const cand: Candidate = {
        mint, entryAtMs, entryMcap: asNumber(r.entry_mcap_usd),
        momentum: asNumber(snap.momentum) ?? asNumber(g.momentum), flow: asNumber(snap.flow) ?? asNumber(g.flow),
        safety: asNumber(snap.safety) ?? asNumber(g.safety), chg1h: asNumber(snap.chg1h) ?? asNumber(g.change1h),
        ageH: pairAt != null ? Math.max(0, (entryAtMs - pairAt) / 3_600_000) : null, honeypot: g.honeypot === true,
      };
      const m = px.get(mint) ?? none;
      const symbol = (r.symbol as string) ?? (px.get(mint)?.symbol as string) ?? null;
      const look = firstLook(cand, m, nowMs);
      const facts = { momentum: cand.momentum, flow: cand.flow, safety: cand.safety, chg1h: cand.chg1h, ageH: cand.ageH, symbol };
      if (look.action === "wait") { sum.waits += 1; continue; }
      const g2 = classify(cand);
      const tier = g2.tier ?? "C";
      const watchSize = g2.tier ? g2.watchSize : 10;
      if (look.action === "buy") {
        const size = affordable(look.size, cash);
        if (size != null && openCount < KEELO.maxOpen && (await buy(db, { mint, symbol, tier, reason: look.reason, size, m, now }))) {
          cash -= size; openCount += 1; sum.buys += 1;
          await db.execute(sql`INSERT INTO keelo_watchlist (mint, status, tier, reason, intel_entry_at, intel_entry_mcap_usd, ref_price_usd, ref_mcap_usd, ref_liq_usd, low_price_usd, high_price_usd, last_price_usd, last_mcap_usd, last_seen_at, facts, closed_at, close_reason)
            VALUES (${mint}, 'bought', ${tier}, ${look.reason}, ${new Date(entryAtMs)}, ${cand.entryMcap}, ${m.price}, ${m.mcap}, ${m.liq}, ${m.price}, ${m.price}, ${m.price}, ${m.mcap}, ${now}, ${JSON.stringify({ ...facts, watchSize })}::jsonb, ${now}, 'immediate buy')
            ON CONFLICT (mint) DO NOTHING`);
          notes.push({ kind: "buy", mint, symbol: symbol ?? mint.slice(0, 5), text: `$${size} ${look.reason}. MC ${fmt(m.mcap)}.` });
          continue;
        }
        // could not afford / full: watch it instead
      }
      const status = look.action === "skip" ? "skipped" : "watching";
      const reason = look.action === "buy" ? `${look.reason}; cash under $10 or max positions, watching` : look.reason;
      await db.execute(sql`INSERT INTO keelo_watchlist (mint, status, tier, reason, intel_entry_at, intel_entry_mcap_usd, ref_price_usd, ref_mcap_usd, ref_liq_usd, low_price_usd, high_price_usd, last_price_usd, last_mcap_usd, last_seen_at, facts, expires_at, closed_at, close_reason)
        VALUES (${mint}, ${status}, ${g2.tier ?? "-"}, ${reason}, ${new Date(entryAtMs)}, ${cand.entryMcap}, ${m.price}, ${m.mcap}, ${m.liq}, ${m.price}, ${m.price}, ${m.price}, ${m.mcap}, ${m.price != null ? now : null},
          ${JSON.stringify({ ...facts, watchSize })}::jsonb, ${status === "watching" ? new Date(nowMs + KEELO.watchTtlMin * 60_000) : null}, ${status === "skipped" ? now : null}, ${status === "skipped" ? look.reason : null})
        ON CONFLICT (mint) DO NOTHING`);
      if (status === "skipped") sum.newSkip += 1; else { sum.newWatch += 1; sum.watching += 1; }
    }
    sum.cash = Math.round(cash * 100) / 100;
    sum.notes = notes.map((n) => `${n.kind} ${n.symbol}: ${n.text}`);
    await db.execute(sql`UPDATE keelo_runs SET finished_at = now(), summary = ${JSON.stringify(sum)}::jsonb WHERE id = ${runId as string}`);
    return sum;
  } catch (error) {
    await db.execute(sql`UPDATE keelo_runs SET finished_at = now(), error = ${error instanceof Error ? error.message.slice(0, 300) : "error"} WHERE id = ${runId as string}`).catch(() => null);
    throw error;
  } finally {
    await releaseKeeloLease(db);
    await notify(notes);
  }
}
