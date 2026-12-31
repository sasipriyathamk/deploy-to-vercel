import { current,poolFacts } from "../ui/ownership.mjs";
import { explainRating } from "./ratings";
import { researchSql, socialEvidence } from "./social";
import { analyze } from "./replay";
import { points, marketSql } from "./evidence";
import { asJson } from "@/lib/db/rows";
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
    query(sql`select * from (${marketSql}) history where mint=${mint} and observed_at<=now()
 union all select mint,checked_at,stage,(payload->>'confidence')::integer,null,null,null,null,null,null,null,null,null,null,null from token_checks where mint=${mint} and checked_at<=now() and payload->>'confidence' ~ '^[0-9]{1,3}$' order by 2,3`),
    query(sql`select greatest(-1,floor(extract(epoch from (block_time-${start}::timestamptz))/900)) bucket,
 count(*) filter(where side='buy') buys,count(*) filter(where side='sell') sells,
 case when count(*) filter(where side='buy')=count(*) filter(where side='buy' and sol_delta<0) then sum(-sol_delta) filter(where side='buy') end bought,
 case when count(*) filter(where side='sell')=count(*) filter(where side='sell' and sol_delta>0) then sum(sol_delta) filter(where side='sell') end sold
 from raw_events e join wallets w on w.address=e.wallet where e.mint=${mint} and not e.err and block_time<=now() and side in ('buy','sell') group by 1 order by 1`),
    query(researchSql(mint, start)),
  ]);
  type Reading = {
    at: number;
    value: N;
    source: string;
    safety?: N;
    momentum?: N;
    flow?: N;
    reasons?: unknown;
    tokenScore?: N;
  };
  const readings: Reading[] = [];
  const snapshots: Sample[] = captures.map((row) => {
    const s = snapFromRow(row);
    const frozen = asJson<Row>(row.keel_state);
    const at = ms(frozen?.at);
    if (at)
      readings.push({
        at,
        value: n(frozen?.confidence),
        source: s.kind + " frozen",
        reasons: frozen?.confidence_reasons,
        tokenScore:
          frozen?.score_breakdown &&
          n((frozen.score_breakdown as Row).total) === n(frozen.score)
            ? n(frozen.score)
            : null,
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
  const series: Sample[] = [];
  for (const h of history) {
    const at = ms(h.observed_at)!,
      source = String(h.source);
    readings.push({
      at,
      source,
      value: n(h.confidence),
      reasons: h.reasons,
      tokenScore: n(h.token_score),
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
  const changes: {
    at: number;
    value: number;
    old: N;
    reason: string;
    tokenScore: N;
  }[] = [];
  let previous: Reading | undefined;
  for (const r of readings.sort((a, b) => a.at - b.at)) {
    if (r.value == null || r.value < 0 || r.value > 100) continue;
    const diffs = (["safety", "momentum", "flow"] as const).flatMap((k) =>
      previous?.[k] != null && r[k] != null && previous[k] !== r[k]
        ? [`${k} ${previous[k]} → ${r[k]}`]
        : [],
    );
    const reasons = Array.isArray(r.reasons)
      ? r.reasons
          .filter(
            (x): x is string =>
              typeof x === "string" &&
              !/wallet|conviction|[A-Za-z0-9]{32}/i.test(x),
          )
          .slice(0, 3)
          .join(" · ")
          .slice(0, 200)
      : "";
    if (previous?.value !== r.value)
      changes.push({
        at: r.at,
        value: r.value,
        tokenScore: r.tokenScore ?? null,
        old: previous?.value ?? null,
        reason:
          r.source +
          " · " +
          ([diffs.join(", "), reasons].filter(Boolean).join(" · ") ||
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
  const ranked = history
    .filter((x) => x.source === "rank" && n(x.holder_count) !== null)
    .at(-1);
  const evidence = analyze(
    t.at,
    t.lock,
    t.lockLiq ?? null,
    points(history),
    Date.now(),
  );
  const [row]=await query(sql`select jsonb_build_object('at',gmgn->'at','holderCount',gmgn->'holderCount','top10Rate',gmgn->'top10Rate','insiderRate',gmgn->'insiderRate') gmgn,gmgn_at from tokens where mint=${mint} LIMIT 1`);
  // Same stored-only ownership policy as the canonical token detail; unknown pool/LP stays unknown.
  const facts={...current(row?.gmgn,row?.gmgn_at),...poolFacts(mint,null,null)};
  return {
    ownership:facts,
    rankHolders: ranked
      ? { at: ms(ranked.observed_at)!, count: n(ranked.holder_count) }
      : null,
    evidence,
    ratings: explainRating(t, stories[0] ?? {}),
    t:{...t,latest:{...t.latest,holders:facts.holders},top:facts.top10,lp:facts.primaryLpLockPct},
    snapshots,
    series: series.filter((s) => s.at >= t.at).sort((a, b) => a.at - b.at),
    changes,
    flow,
    pre,
    theses: (asJson<Row[]>(stories[0]?.theses) ?? [])
      .filter((x) => typeof x.text === "string" && Number(x.at) <= Date.now())
      .slice(0, 3)
      .map((x) => ({ at: Number(x.at), text: String(x.text).slice(0, 220) })),
    social: socialEvidence(stories[0]?.reports, t.at),
    story: String(stories[0]?.text ?? ""),
    thesis: thesis(t, pre, snapshots.length, evidence),
  };
}
export type Detail = Awaited<ReturnType<typeof detail>>;
