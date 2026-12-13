import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asRows, asNumber as n } from "@/lib/db/rows";
import { snapFromRow } from "@/lib/ui/snapshots";
import { ms, type Row } from "./read";
import { thesis } from "./thesis";
import type { Sample, Token, N } from "./model";

export async function detail(db: AppDb, t: Token) {
  const mint = t.mint,
    start = new Date(t.at).toISOString();
  const query = async (q: ReturnType<typeof sql>) =>
    asRows<Row>(await db.execute(q));
  const [captures, history, trades, stories] = await Promise.all([
    query(sql`select id,kind,status,completed_at,fields,keel_state,
 coalesce(fields#>>'{price_usd,v}',keel_state->>'price_usd') price,
 coalesce(fields#>>'{buys_h1,v}',keel_state->>'buys_h1') buys,
 coalesce(fields#>>'{sells_h1,v}',keel_state->>'sells_h1') sells
 from capture_snapshots where mint=${mint} and completed_at<=now() order by completed_at,id`),
    query(sql`select observed_at,source,confidence,safety,momentum,flow,price_usd,mcap_usd,liq_usd,holder_count from token_score_history where mint=${mint} and observed_at<=now()
 union all select checked_at,stage,(payload->>'confidence')::integer,null,null,null,null,null,null,null from token_checks where mint=${mint} and checked_at<=now() and payload->>'confidence' ~ '^[0-9]{1,3}$' order by 1`),
    query(sql`select greatest(-1,floor(extract(epoch from (block_time-${start}::timestamptz))/900)) bucket,
 count(*) filter(where side='buy') buys,count(*) filter(where side='sell') sells,
 case when count(*) filter(where side='buy')=count(*) filter(where side='buy' and sol_delta<0) then sum(-sol_delta) filter(where side='buy') end bought,
 case when count(*) filter(where side='sell')=count(*) filter(where side='sell' and sol_delta>0) then sum(sol_delta) filter(where side='sell') end sold
 from raw_events e join wallets w on w.address=e.wallet where e.mint=${mint} and not e.err and block_time<=now() and side in ('buy','sell') group by 1 order by 1`),
    query(
      sql`select text from token_ai_story where mint=${mint} order by created_at desc limit 1`,
    ),
  ]);
  type Reading = {
    at: number;
    value: N;
    source: string;
    safety?: N;
    momentum?: N;
    flow?: N;
  };
  const readings: Reading[] = [];
  const snapshots: Sample[] = captures.map((row) => {
    const s = snapFromRow(row);
    readings.push({
      at: s.at!,
      value: s.conf,
      source: s.kind,
      safety: s.safety,
      momentum: s.momentum,
      flow: s.flow,
    });
    return {
      at: s.at!,
      mc: s.mcap,
      price: n(row.price),
      liq: s.liq,
      holders: s.holders,
      buys: n(row.buys),
      sells: n(row.sells),
      source: s.kind,
    };
  });
  const series = [...snapshots];
  for (const h of history) {
    const at = ms(h.observed_at)!,
      source = String(h.source);
    readings.push({
      at,
      source,
      value: n(h.confidence),
      safety: n(h.safety),
      momentum: n(h.momentum),
      flow: n(h.flow),
    });
    if (n(h.mcap_usd) != null)
      series.push({
        at,
        source,
        mc: n(h.mcap_usd),
        price: n(h.price_usd),
        liq: n(h.liq_usd),
        holders: n(h.holder_count),
        buys: null,
        sells: null,
      });
  }
  readings.push({ at: t.at, value: t.lockScore, source: "Lock" });
  const changes: { at: number; value: number; old: N; reason: string }[] = [];
  let previous: Reading | undefined;
  for (const r of readings.sort((a, b) => a.at - b.at)) {
    if (r.value == null || r.value < 0 || r.value > 100) continue;
    const diffs = (["safety", "momentum", "flow"] as const).flatMap((k) =>
      previous?.[k] != null && r[k] != null && previous[k] !== r[k]
        ? [`${k} ${previous[k]} → ${r[k]}`]
        : [],
    );
    if (previous?.value !== r.value)
      changes.push({
        at: r.at,
        value: r.value,
        old: previous?.value ?? null,
        reason:
          r.source +
          " · " +
          (diffs.join(", ") ||
            (previous ? "cause unrecorded · fallback" : "first reading")),
      });
    previous = r;
  }
  const pre = Number(trades.find((x) => Number(x.bucket) < 0)?.buys ?? 0);
  const flow = trades
    .filter((x) => Number(x.bucket) >= 0)
    .map((x) => ({
      at: t.at + Number(x.bucket) * 900000,
      buys: Number(x.buys),
      sells: Number(x.sells),
      buySOL: Number(x.buys) ? n(x.bought) : 0,
      sellSOL: Number(x.sells) ? n(x.sold) : 0,
    }));
  return {
    t,
    snapshots,
    series: series.filter((s) => s.at >= t.at).sort((a, b) => a.at - b.at),
    changes,
    flow,
    pre,
    story: String(stories[0]?.text ?? ""),
    thesis: thesis(t, pre, snapshots.length),
  };
}
export type Detail = Awaited<ReturnType<typeof detail>>;
