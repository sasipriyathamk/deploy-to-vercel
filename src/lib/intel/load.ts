import { isSourceLabel, sourceLabelsOf } from "@/lib/sources/labels";
import { WALLET_ORIGIN_SQL } from "@/lib/sources/enabled";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asBoolean, asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { evaluateGate, INTEL_FROZEN_CONF_OK, isLogOnly, isWatchConf } from "./gate";
import { isDead } from "./stats";
import type { IntelCard, IntelDetail, IntelEventRow, IntelLiveRow, IntelPending, IntelQuality, IntelSnapshot, IntelWalletBuy } from "./types";

const ms = (v: unknown): number | null => asDate(v)?.getTime() ?? null;
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Current MC: the newer of the Intel price (DexScreener, ~20s) and the pipeline's last price. */
function currentOf(r: Record<string, unknown>): { c: number | null; lq: number | null; ob: number | null } {
  const liveAt = ms(r.live_at);
  const tokAt = ms(r.tok_at);
  const useLive = asNumber(r.live_mcap) != null && (tokAt == null || (liveAt ?? 0) >= tokAt);
  if (useLive) return { c: asNumber(r.live_mcap), lq: asNumber(r.live_liq) ?? asNumber(r.tok_liq), ob: liveAt };
  return { c: asNumber(r.tok_mcap) ?? asNumber(r.live_mcap), lq: asNumber(r.tok_liq) ?? asNumber(r.live_liq), ob: tokAt ?? liveAt };
}

const BOARD_SQL = sql`
  SELECT e.mint, COALESCE(m.wallet_count, 0) AS wallet_count, e.entry_at, e.entry_count, e.entry_source, e.entry_mcap_usd, e.approx,
    (e.snapshot->>'conf')::float8 AS conf,
    t.symbol, t.name, t.image_url, t.confidence AS live_conf, t.pair_created_at, t.last_mcap_usd AS tok_mcap, t.last_liq_usd AS tok_liq, t.price_at AS tok_at, t.discovery_source, t.discovery_sources,
    l.mcap_usd AS live_mcap, l.liq_usd AS live_liq, l.price_at AS live_at, l.peak_mcap_usd, l.peak_at, l.hit_2x_at,
    (c.mint IS NOT NULL) AS locked
  FROM intel_entries e
  LEFT JOIN multi_intel m ON m.mint = e.mint
  LEFT JOIN tokens t ON t.mint = e.mint
  LEFT JOIN intel_live l ON l.mint = e.mint
  LEFT JOIN conf80_locks c ON c.mint = e.mint
  WHERE e.excluded_at IS NULL AND ${INTEL_FROZEN_CONF_OK} AND (e.entry_source = 'lock' OR m.wallet_count >= 2)
    AND ${sql.raw(WALLET_ORIGIN_SQL)}
  ORDER BY e.entry_at DESC`;

export function cardFromRow(r: Record<string, unknown>): IntelCard {
  const cur = currentOf(r);
  const entry = asNumber(r.entry_mcap_usd);
  const peak = asNumber(r.peak_mcap_usd);
  const hit2x = r.hit_2x_at != null;
  // Floor the after-entry peak at 2× entry when the sticky flag is set, so a later
  // refresh cannot drop the card back below the 2× win line.
  const pk = entry != null && entry > 0 && hit2x ? Math.max(peak ?? 0, cur.c ?? 0, entry * 2) : peak;
  return {
    m: String(r.mint),
    s: str(r.symbol) ?? String(r.mint).slice(0, 5),
    n: str(r.name),
    img: str(r.image_url),
    at: ms(r.entry_at) ?? 0,
    n0: asNumber(r.entry_count) ?? 2,
    n1: asNumber(r.wallet_count) ?? 2,
    e: entry,
    c: cur.c,
    pk,
    pt: ms(r.peak_at),
    lq: cur.lq,
    cf: asNumber(r.conf),
    ob: cur.ob,
    d: isDead(cur.c, cur.lq),
    ap: asBoolean(r.approx) ?? false,
    lk: asBoolean(r.locked) ?? false,
    lc: asNumber(r.live_conf),
    ta: ms(r.pair_created_at),
    so: r.entry_source === "lock" ? "lock" : "multi",
    lo: isLogOnly(entry),
    ds: sourceLabelsOf(r.discovery_sources),
    dsf: isSourceLabel(r.discovery_source) ? r.discovery_source : null,
  };
}

/** Every Multi Intel token with an entry snapshot, newest entry first. One query. */
export async function loadIntelCards(db: AppDb): Promise<IntelCard[]> {
  return asRows<Record<string, unknown>>(await db.execute(BOARD_SQL)).map(cardFromRow);
}

/** Live-only fields for the poll. No names or images: the client already has them. */
export function liveFromCards(cards: IntelCard[]): IntelLiveRow[] {
  return cards.map((c) => ({ m: c.m, lc: c.lc, c: c.c, pk: c.pk, pt: c.pt, lq: c.lq, ob: c.ob, n1: c.n1, d: c.d }));
}

const chg = (now: number | null, then: number | null | undefined): number | null =>
  now != null && then != null && then > 0 ? (now / then - 1) * 100 : null;

/** Stored GMGN fields for the detail sheet. Growth and change are vs the frozen entry snapshot. No API call. */
export function qualityOf(g: Record<string, unknown> | null, entry: IntelSnapshot | null): IntelQuality | null {
  if (!g || typeof g !== "object") return null;
  const n = (k: string) => asNumber(g[k]);
  const b = (k: string) => (typeof g[k] === "boolean" ? (g[k] as boolean) : null);
  const holders = n("holderCount");
  const liq = n("liqUsd");
  return {
    at: n("at"),
    holders, holdersChgPct: chg(holders, entry?.holders),
    liq, liqChgPct: chg(liq, entry?.liq),
    buys1h: n("buys1h"), sells1h: n("sells1h"), buyPressure: n("buyPressure"),
    bundler: n("bundlerRate"), insider: n("insiderRate"), devHold: n("devHoldRate"), top10: n("top10Rate"), rug: n("rugRatio"), botDegen: n("botDegenRate"),
    sniper: n("sniperCount"), smart: n("smartDegen"), kol: n("renowned"), serialDev: n("creatorCreated"),
    mintRenounced: b("mintRenounced"), freezeRenounced: b("freezeRenounced"),
  };
}

export async function loadIntelDetail(db: AppDb, mint: string): Promise<IntelDetail | null> {
  const e = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT e.*, COALESCE(m.wallet_count, 0) AS wallet_count FROM intel_entries e LEFT JOIN multi_intel m ON m.mint = e.mint
    WHERE e.mint = ${mint} AND e.excluded_at IS NULL AND ${INTEL_FROZEN_CONF_OK} AND (e.entry_source = 'lock' OR m.wallet_count >= 2)`))[0];
  if (!e) return null;
  const [events, buys, lock, live, tok] = await Promise.all([
    db.execute(sql`SELECT count, at, mcap_usd, approx, label FROM intel_events WHERE mint = ${mint} ORDER BY count`),
    db.execute(sql`
      SELECT DISTINCT ON (r.wallet) r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label, r.signature,
        COALESCE(r.block_time, r.ingested_at) AS at, r.sol_delta
      FROM raw_events r JOIN wallets w ON w.address = r.wallet
      WHERE r.mint = ${mint} AND r.side = 'buy' AND NOT COALESCE(r.err, false)
      ORDER BY r.wallet, COALESCE(r.block_time, r.ingested_at)`),
    db.execute(sql`SELECT locked_at, entry_mcap_usd, relock FROM conf80_locks WHERE mint = ${mint}`),
    db.execute(sql`SELECT mcap_usd, liq_usd, price_at, peak_mcap_usd, peak_at FROM intel_live WHERE mint = ${mint}`),
    db.execute(sql`SELECT last_mcap_usd, last_liq_usd, price_at, confidence, gmgn, market_source FROM tokens WHERE mint = ${mint}`),
  ]);
  const eventRows: IntelEventRow[] = asRows<Record<string, unknown>>(events).map((x) => ({
    count: asNumber(x.count) ?? 0,
    at: asDate(x.at)!.toISOString(),
    mcap: asNumber(x.mcap_usd),
    approx: asBoolean(x.approx) ?? false,
    label: str(x.label),
  }));
  const wallets: IntelWalletBuy[] = asRows<Record<string, unknown>>(buys)
    .map((x) => ({
      address: String(x.wallet),
      label: str(x.label) ?? "wallet",
      at: asDate(x.at)?.toISOString() ?? null,
      sol: asNumber(x.sol_delta) != null ? Math.abs(asNumber(x.sol_delta)!) : null,
      sig: str(x.signature),
    }))
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
  const lockRow = asRows<Record<string, unknown>>(lock)[0];
  const l = asRows<Record<string, unknown>>(live)[0] ?? {};
  const t = asRows<Record<string, unknown>>(tok)[0] ?? {};
  const cur = currentOf({ live_mcap: l.mcap_usd, live_liq: l.liq_usd, live_at: l.price_at, tok_mcap: t.last_mcap_usd, tok_liq: t.last_liq_usd, tok_at: t.price_at });
  return {
    m: mint,
    entryAt: asDate(e.entry_at)!.toISOString(),
    entryCount: asNumber(e.entry_count) ?? 2,
    entrySource: e.entry_source === "lock" ? "lock" : "multi",
    entryMcap: asNumber(e.entry_mcap_usd),
    source: e.source === "backfill" ? "backfill" : "live",
    approx: asBoolean(e.approx) ?? false,
    approxNote: str(e.approx_note),
    snapshot: (asJson<IntelSnapshot>(e.snapshot) ?? ({} as IntelSnapshot)),
    quality: qualityOf(asJson<Record<string, unknown>>(t.gmgn), asJson<IntelSnapshot>(e.snapshot)),
    events: eventRows,
    wallets,
    lock: lockRow ? { at: asDate(lockRow.locked_at)!.toISOString(), entryMcap: asNumber(lockRow.entry_mcap_usd), relock: Boolean(lockRow.relock) } : null,
    live: { mcap: cur.c, liq: cur.lq, at: cur.ob ? new Date(cur.ob).toISOString() : null, peakMcap: asNumber(l.peak_mcap_usd), peakAt: asDate(l.peak_at)?.toISOString() ?? null, conf: asNumber(t.confidence), source: str(t.market_source) },
  };
}

/** Display only: a known-but-old MC reads "MC $X stale 8m" instead of "no fresh MC". The gate itself is unchanged. */
export function staleWhy(why: string[] | undefined, lastMc: number | null, at: number | null, now = Date.now()): string {
  if (!why || why.length === 0) return "checking";
  if (lastMc == null || !(lastMc > 0) || at == null) return why.join(" · ");
  const mins = Math.max(1, Math.round((now - at) / 60_000));
  const text = lastMc >= 1e4 ? `$${(lastMc / 1e3).toFixed(1)}K` : lastMc >= 1e3 ? `$${(lastMc / 1e3).toFixed(2)}K` : `$${Math.round(lastMc)}`;
  return why.map((w) => (w === "no fresh MC" ? `MC ${text} stale ${mins}m` : w)).join(" · ");
}

/** Multi Intel tokens (2+ real buys) still waiting on conf >= 80 and a fresh MC >= $11K. Small and muted on the page. */
export async function loadIntelPending(db: AppDb): Promise<IntelPending[]> {
  const rows = asRows<Record<string, unknown>>(await db.execute(sql`
    SELECT m.mint, m.wallet_count, t.symbol, t.image_url, t.last_mcap_usd, t.last_checked_at, GREATEST(t.last_checked_at, t.price_at) AS mc_at
    FROM multi_intel m JOIN tokens t ON t.mint = m.mint
    WHERE m.wallet_count >= 2 AND NOT EXISTS (SELECT 1 FROM intel_entries e WHERE e.mint = m.mint)
    ORDER BY m.updated_at DESC LIMIT 60`));
  if (rows.length === 0) return [];
  const gate = await evaluateGate(db, rows.map((r) => String(r.mint)));
  const out = rows.map((r) => {
    const g = gate.get(String(r.mint));
    return {
      m: String(r.mint),
      s: str(r.symbol) ?? String(r.mint).slice(0, 5),
      img: str(r.image_url),
      n: asNumber(r.wallet_count) ?? 2,
      cf: g?.conf ?? null,
      mc: g?.mcap ?? asNumber(r.last_mcap_usd),
      why: staleWhy(g?.why, asNumber(r.last_mcap_usd), asDate(r.mc_at)?.getTime() ?? null),
      w: isWatchConf(g?.conf),
      ck: asDate(r.last_checked_at)?.getTime() ?? null,
    };
  });
  // Watch list (conf 70-79) first, then by conf: those are the ones that can enter on the next re-score.
  return out.sort((a, b) => Number(b.w) - Number(a.w) || (b.cf ?? -1) - (a.cf ?? -1));
}
