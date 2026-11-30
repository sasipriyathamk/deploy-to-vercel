/** View-only token dossier for the wallet review: fresh market (fallback chain, cached 90s), status, wallets, Keelo, snapshot timeline. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db/index";
import { asDate, asJson, asNumber, asRows } from "@/lib/db/rows";
import { getDexSnapshots } from "@/lib/market";
import { tokenFromRow, type PulledToken } from "./review";
import { ensureTokenSocials } from "@/lib/socials/run";
import { loadSocial, type TokenSocialRow } from "@/lib/socials/store";

export const HISTORY_PAGE = 50;

export async function tokenDossier(db: AppDb, mint: string, page = 0) {
  const [tokR, outR, intelR, lockR, multiR, buysR, keeloR, tradesR, histR, histN] = await Promise.all([
    db.execute(sql`SELECT mint, symbol, name, image_url, status, first_seen_at, first_seen_mcap_usd, confidence, confidence_reasons, pair_created_at,
      last_price_usd, last_mcap_usd, last_liq_usd, last_vol_h1, last_vol_h24, last_buys_h1, last_sells_h1, last_price_change_h1, price_at, market_source,
      ath_mcap_usd, ath_at, gmgn, gmgn_at, sniper_wallet, venue, graduated, archive_reason FROM tokens WHERE mint = ${mint}`),
    db.execute(sql`SELECT ${mint}::text AS wallet, t.mint, t.first_seen_at AS bought_at, t.symbol, t.sniper_wallet, t.confidence, t.first_seen_mcap_usd, t.sniper_buy_mcap_usd,
      t.ath_mcap_usd, t.last_mcap_usd, t.last_liq_usd, t.price_at, e.entry_at AS intel_at, e.entry_mcap_usd AS intel_mcap, e.entry_source,
      l.mcap_usd AS live_mcap, l.liq_usd AS live_liq, l.price_at AS live_at, l.peak_mcap_usd AS intel_peak, c.locked_at, m.wallet_count
      FROM tokens t LEFT JOIN intel_entries e ON e.mint = t.mint AND e.excluded_at IS NULL LEFT JOIN intel_live l ON l.mint = t.mint
      LEFT JOIN conf80_locks c ON c.mint = t.mint LEFT JOIN multi_intel m ON m.mint = t.mint WHERE t.mint = ${mint}`),
    db.execute(sql`SELECT entry_at, entry_count, entry_source, entry_mcap_usd, approx, approx_note, snapshot FROM intel_entries WHERE mint = ${mint} AND excluded_at IS NULL`),
    db.execute(sql`SELECT locked_at, entry_confidence, entry_mcap_usd, peak_mcap_usd, peak_at, entry_safety, entry_momentum, entry_flow, relock FROM conf80_locks WHERE mint = ${mint}`),
    db.execute(sql`SELECT wallet_count, wallets FROM multi_intel WHERE mint = ${mint}`),
    db.execute(sql`SELECT r.wallet, COALESCE(w.label, left(r.wallet, 4) || '…') AS label, w.enabled, min(COALESCE(r.block_time, r.ingested_at)) AS at, sum(abs(COALESCE(r.sol_delta, 0))) AS sol, count(*) AS n
      FROM raw_events r JOIN wallets w ON w.address = r.wallet WHERE r.mint = ${mint} AND r.side = 'buy' AND NOT COALESCE(r.err, false) GROUP BY r.wallet, w.label, w.enabled ORDER BY at`),
    db.execute(sql`SELECT * FROM keelo_positions WHERE mint = ${mint}`),
    db.execute(sql`SELECT side, kind, usd, mcap_usd, x, reason, at FROM keelo_trades WHERE mint = ${mint} ORDER BY at`),
    db.execute(sql`SELECT observed_at, source, confidence, safety, momentum, flow, mcap_usd, liq_usd, holder_count, top10_rate, smart_degen_count, renowned_count,
      change_5m, change_1h, buy_pressure, bundler_rate, insider_rate, rug_ratio FROM token_score_history WHERE mint = ${mint} ORDER BY observed_at DESC
      LIMIT ${HISTORY_PAGE} OFFSET ${page * HISTORY_PAGE}`),
    db.execute(sql`SELECT count(*)::int AS n FROM token_score_history WHERE mint = ${mint}`),
  ]);
  const tok = asRows<Record<string, unknown>>(tokR)[0];
  if (!tok) return null;
  let live: { price: number | null; mcap: number | null; liq: number | null; volH1: number | null; buysH1: number | null; sellsH1: number | null; chgH1: number | null; source: string; at: number | null } | null = null;
  try {
    const snap = (await getDexSnapshots(db, [mint])).get(mint);
    if (snap) live = { price: snap.priceUsd, mcap: snap.mcapUsd, liq: snap.liqUsd, volH1: snap.volH1, buysH1: snap.buysH1, sellsH1: snap.sellsH1, chgH1: snap.priceChangeH1 ?? null, source: snap.source, at: snap.observedAt ? Date.parse(snap.observedAt) : null };
  } catch {
    live = null; // fallback chain failed: the page shows the last stored market values instead
  }
  try { await ensureTokenSocials(db, mint); } catch { /* display-only refresh; page still renders stored data */ }
  const socials: TokenSocialRow | null = await loadSocial(db, mint);
  const outcome: PulledToken = tokenFromRow({ ...asRows<Record<string, unknown>>(outR)[0], ...(live?.mcap != null ? { live_mcap: live.mcap, live_liq: live.liq, live_at: new Date(live.at ?? Date.now()) } : {}) });
  const intel = asRows<Record<string, unknown>>(intelR)[0] ?? null;
  return {
    tok, live, outcome,
    intel: intel ? ({ ...intel, snapshot: asJson<Record<string, unknown>>(intel.snapshot) ?? {} } as Record<string, unknown> & { snapshot: Record<string, unknown> }) : null,
    lock: asRows<Record<string, unknown>>(lockR)[0] ?? null,
    multi: asRows<Record<string, unknown>>(multiR)[0] ?? null,
    buys: asRows<Record<string, unknown>>(buysR),
    keelo: asRows<Record<string, unknown>>(keeloR)[0] ?? null,
    trades: asRows<Record<string, unknown>>(tradesR),
    history: asRows<Record<string, unknown>>(histR),
    historyTotal: asNumber(asRows<Record<string, unknown>>(histN)[0]?.n) ?? 0,
    gmgn: asJson<Record<string, unknown>>(tok.gmgn) ?? null,
    gmgnAt: asDate(tok.gmgn_at)?.getTime() ?? null,
    socials,
  };
}
