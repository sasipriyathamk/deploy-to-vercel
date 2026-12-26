import { current } from "../ui/ownership.mjs";
import { sql } from "drizzle-orm";
import { getDb, type AppDb } from "@/lib/db";
import { asRows, asJson, asNumber as num, asDate } from "@/lib/db/rows";
import { entryEvidence } from "@/lib/ui/fresh-survival-logic";
import { httpsUrl } from "@/lib/logic/metadata";
import type { Sample, Series } from "./types";

type Raw = Record<string, unknown>;
const stamp = (v: unknown) => asDate(v)?.getTime() ?? null;
const list = (v: unknown) => asJson<Raw[]>(v) ?? [];
const hour = 3600_000;

// One transaction snapshot. Do not fetch wallet addresses, private notes, social
// post text, provider payloads or outcome columns. A cron cutoff selects *mints*,
// not individual observations, so replays keep their original lock reference.
export async function loadSamples(options: { db?: AppDb; since?: Date } = {}): Promise<Series[]> {
  const db = options.db ?? await getDb();
  const since = options.since?.toISOString() ?? null;
  const result = await db.execute(sql`
    WITH retained AS (
      SELECT mint,symbol,locked_at FROM conf80_locks
      UNION ALL SELECT mint,symbol,locked_at FROM fresh_lifecycle_entries
      UNION ALL SELECT mint,symbol,observed_at FROM diamond_events WHERE kind='Lock'
      UNION ALL SELECT mint,NULL::text,first_locked_at FROM conf80_lock_ledger
    ), recent AS (
      SELECT DISTINCT ON (mint) mint,symbol,locked_at FROM retained
      WHERE locked_at<=now() ORDER BY mint,locked_at DESC,symbol
    ), scope AS MATERIALIZED (
      SELECT r.*, t.price_at,t.last_mcap_usd,t.last_price_usd,t.last_liq_usd,t.last_vol_m5,t.last_vol_h1,
        t.last_buys_m5,t.last_sells_m5,t.symbol ticker,t.last_checked_at,t.confidence,
        t.name,t.image_url,t.socials token_socials,t.gmgn,t.gmgn_at,t.total_holders,t.rug_full_at,t.top10_pct,t.insider_supply_pct,t.dex_id,
        q.observed_at quote_at,q.mc quote_mc,q.price quote_price,q.liq quote_liq,q.vol5 quote_vol5,q.vol60 quote_vol60,
        q.buys quote_buys,q.sells quote_sells,q.source quote_source,q.dex quote_dex,q.socials quote_socials,
        l.price_at intel_at,l.mcap_usd intel_mc,l.price_usd intel_price,l.liq_usd intel_liq,
        activity.last_at
      FROM recent r LEFT JOIN tokens t USING(mint) LEFT JOIN intel_live l USING(mint) LEFT JOIN diamond_latest_quotes q USING(mint)
      LEFT JOIN LATERAL (
        SELECT max(a) last_at FROM (
          SELECT max(observed_at) a FROM fresh_lifecycle_quotes WHERE mint=r.mint AND observed_at<=now()
          UNION ALL SELECT max(observed_at) FROM token_score_history WHERE mint=r.mint AND observed_at<=now() AND mcap_usd>0
          UNION ALL SELECT max(observed_at) FROM degen_samples WHERE mint=r.mint AND observed_at<=now()
          UNION ALL SELECT max(observed_at) FROM diamond_market_samples WHERE mint=r.mint AND observed_at<=now()
        ) ticks
      ) activity ON true
      WHERE greatest(r.locked_at,t.price_at,l.price_at,q.observed_at,activity.last_at)>=coalesce(${since}::timestamptz,'-infinity')
      ORDER BY greatest(r.locked_at,t.price_at,l.price_at,q.observed_at,activity.last_at) DESC,r.mint LIMIT 600
    ), locks AS (
      SELECT p.mint,p.locked_at at,p.entry_mcap_usd mc,p.entry_price_usd price,p.entry_liq_usd liq,
        p.entry_confidence conf,CASE WHEN p.origin='current' THEN 'Lock' ELSE 'Archive' END src
      FROM scope s JOIN keel_archive.lock_proof p USING(mint)
      UNION ALL SELECT mint,first_locked_at,first_entry_mcap_usd,first_entry_price_usd,first_liq_usd,first_confidence,'Ledger'
      FROM scope JOIN conf80_lock_ledger USING(mint)
      UNION ALL SELECT e.mint,e.locked_at,e.entry_mcap_usd,e.entry_price_usd,e.entry_liq_usd,e.entry_confidence,'Fresh lock'
      FROM scope JOIN fresh_lifecycle_entries e USING(mint)
    ), history AS (
      SELECT mint,json_agg(x ORDER BY x.at,x.src) entries FROM locks x
      WHERE at<=now() AND mc>0 GROUP BY mint
    )
    SELECT s.*,now() as cutoff,h.entries,ts.website,ts.telegram,ts.twitter_url,
      (SELECT json_agg(snapshot) FROM diamond_events WHERE mint=s.mint AND observed_at<=now() AND kind='Lock') saved,
      (SELECT json_agg(q) FROM (SELECT kind,observed_at at,entry_mc mc,reason,prospective FROM diamond_events
        WHERE mint=s.mint AND kind<>'Lock' AND observed_at<=now()
        ORDER BY observed_at DESC,kind LIMIT 24) q) recorded,
      (SELECT json_agg(observed_at) FROM market_quote_quarantine WHERE mint=s.mint AND observed_at>=now()-interval '90 days') rejected,
      (SELECT json_agg(json_build_array(q.at,q.mc,q.price,q.liq,q.vol5,q.vol60,q.buys,q.sells) ORDER BY q.at DESC) FROM (
        SELECT observed_at at,mc,price,liq,vol5,vol60,buys,sells
        FROM diamond_market_samples WHERE mint=s.mint AND observed_at<=now()
        ORDER BY observed_at DESC LIMIT 600
      ) q) market,
      (SELECT json_agg(q) FROM (
        SELECT observed_at at,mc,price_usd price,liq,vol5,vol60,buys,sells,'Degen' src
        FROM degen_samples WHERE mint=s.mint AND observed_at<=now() ORDER BY observed_at DESC LIMIT 32
      ) q) degen,
      (SELECT json_agg(q) FROM (
        SELECT price_at at,mc,liq,vol5,vol60,buys,sells,'Desk' src
        FROM desk_evidence WHERE mint=s.mint AND price_at<=recorded_at AND recorded_at<=now()
          AND recorded_at-price_at<=interval '90 seconds' ORDER BY recorded_at DESC LIMIT 24
      ) q) desk,
      (SELECT json_agg(q) FROM (
        SELECT observed_at at,mcap_usd mc,price_usd price,liq_usd liq,confidence conf,holder_count holders,
          smart_degen_count smart,buy_pressure share,bundler_rate bundler,insider_rate insider,dev_hold_rate dev,top10_rate top10,safety,'Score history' src
        FROM token_score_history WHERE mint=s.mint AND observed_at<=now() AND mcap_usd>0
        ORDER BY observed_at DESC,id DESC LIMIT 64
      ) q) ranks,
      (SELECT json_agg(q) FROM (
        SELECT f.observed_at at,f.mc,f.price,f.liq,f.vol5,f.vol60,f.buys,f.sells,'Fresh' src
        FROM fresh_lifecycle_quotes f WHERE f.mint=s.mint AND f.observed_at<=now() AND f.mc>0
        ORDER BY observed_at DESC,locked_at DESC,source LIMIT 96
      ) q) fresh,
      (SELECT json_agg(q) FROM (
        SELECT e.locked_at,e.pre_at,e.pre_dex,e.pre_migrated,e.prior_pool,e.pre_gmgn_at,e.pre_gmgn_exchange,
          p.pair_created_at,p.observed_at at,p.mc,p.price,p.liq,p.vol5,p.vol60,p.buys,p.sells,'PumpSwap' src
        FROM fresh_lifecycle_entries e JOIN LATERAL (
          SELECT * FROM fresh_lifecycle_quotes f WHERE f.mint=e.mint AND f.locked_at=e.locked_at
          AND f.dex='pumpswap' AND f.pair_created_at<=f.observed_at AND f.observed_at<=now() AND f.mc>0
          ORDER BY f.observed_at LIMIT 1
        ) p ON true WHERE e.mint=s.mint
      ) q) pools,
      (SELECT json_agg(q) FROM (
        SELECT greatest(block_time,ingested_at) at,block_time,
          dense_rank() over(order by wallet) wid
        FROM raw_events r JOIN wallets w ON w.address=r.wallet WHERE r.mint=s.mint AND NOT r.err
          AND side='buy' AND block_time BETWEEN now()-interval '7 days' AND now() AND ingested_at<=now()
        ORDER BY greatest(block_time,ingested_at) DESC LIMIT 128
      ) q) demand,
      (SELECT json_agg(q) FROM (
        SELECT captured_at at,pre_lock_theses posts,'FOMO' label FROM fomo_lock_snapshots
          WHERE mint=s.mint AND captured_at<=now() AND pre_lock_theses>0
        UNION ALL SELECT r.fetched_at,count(*)::int,'Public posts' FROM social_reports r JOIN social_posts p ON p.report_id=r.id
          WHERE r.mint=s.mint AND r.fetched_at<=now() AND p.class='good' AND NOT p.ticker_only
          AND (p.published_at IS NULL OR p.published_at<=r.fetched_at) GROUP BY r.id,r.fetched_at
        UNION ALL SELECT updated_at,NULL,concat_ws(' · ',CASE WHEN cto THEN 'CTO' END,CASE WHEN dex_paid THEN 'DEX paid' END,
          CASE WHEN twitter_url<>'' THEN 'X' END,CASE WHEN telegram<>'' THEN 'Telegram' END,CASE WHEN website<>'' THEN 'Website' END)
          FROM token_socials WHERE mint=s.mint AND updated_at<=now()
        ORDER BY 1 DESC LIMIT 24
      ) q) socials
    FROM scope s LEFT JOIN history h USING(mint) LEFT JOIN token_socials ts USING(mint)
  `);
  return asRows<Raw>(result).flatMap(assemble);
}

function assemble(row: Raw): Series[] {
  const cutoff = stamp(row.cutoff)!;
  const rejected = new Set((asJson<string[]>(row.rejected) ?? []).map(stamp));
  const byTime = new Map<number, Sample>();
  function add(q: Raw, lock = false, migrated?: boolean) {
    const at = stamp(q.at), mc = num(q.mc);
    if (!at || !mc || mc <= 0 || at>cutoff || rejected.has(at)) return;
    const buys = num(q.buys), sells = num(q.sells), share = num(q.share);
    const trades = buys!=null && sells!=null ? buys+sells : null;
    const vol = num(q.vol5), hourly = num(q.vol60);
    const s: Sample = {
      at: new Date(at).toISOString(), mc, price:num(q.price), liq:num(q.liq),
      confidence:num(q.conf), holders:num(q.holders), smart:num(q.smart),
      bundler:num(q.bundler),insider:num(q.insider),dev:num(q.dev),top10:num(q.top10),safety:num(q.safety),
      volume5m:vol, trades5m:trades, pace:vol!=null && hourly && hourly>0 ? 12*vol/hourly : null,
      buyShare:trades && buys!=null ? 100*buys/trades : share!=null && share>=0 && share<=1 ? share*100 : null,
      source:String(q.src),lock,migrated,
    };
    const prior = byTime.get(at);
    if (!prior) { byTime.set(at,s); return; }
    // Keep the frozen lock when another source has a different cap at the same instant.
    if (Math.abs(mc/prior.mc-1)>0.2) { if (!prior.lock) prior.conflict = true; return; }
    for (const key of ['price','liq','holders','smart','confidence','volume5m','trades5m','pace','buyShare','bundler','insider','dev','top10','safety'] as const) prior[key] ??= s[key];
    if (migrated) prior.migrated = true;
  }
  for (const s of list(row.saved)) add({...s,conf:s.confidence,src:s.source},true);
  for (const q of list(row.entries)) add(q,true);
  const first = Math.min(...byTime.keys());
  if (!Number.isFinite(first)) return [];
  for (const q of list(row.pools)) {
    const verified = entryEvidence({lockAt:stamp(q.locked_at)!,preAt:stamp(q.pre_at),preDex:q.pre_dex as string|null,
      preMigrated:q.pre_migrated===true,priorPool:q.prior_pool===true,preGmgnAt:stamp(q.pre_gmgn_at),
      preGmgnExchange:q.pre_gmgn_exchange as string|null,poolAt:stamp(q.pair_created_at)});
    if (verified === 'verified curve') add(q,false,true);
  }
  // The largest history array uses compact positional rows: same observations,
  // limits and fields, less JSON transfer. Preserve source priority and tie order.
  for(const [at,mc,price,liq,vol5,vol60,buys,sells] of asJson<unknown[][]>(row.market)??[])
    add({at,mc,price,liq,vol5,vol60,buys,sells,src:"Radar market"});
  for (const key of ['degen','fresh','desk','ranks']) for (const q of list(row[key])) add(q);
  // last_updated_at also changes on book synchronization without a fresh quote.
  // Use price_at only and avoid carrying provider metrics onto a later price tick.
  const elapsed = (stamp(row.price_at) ?? 0) - (stamp(row.last_checked_at) ?? 0);
  const context = elapsed>=0 && elapsed<=90_000 ? {
    liq:row.last_liq_usd,conf:row.confidence,vol5:row.last_vol_m5,vol60:row.last_vol_h1,
    buys:row.last_buys_m5,sells:row.last_sells_m5,
  } : {};
  // Each latest-market record is from one provider response, not a mix of quote timestamps.
  add({at:row.quote_at,mc:row.quote_mc,price:row.quote_price,liq:row.quote_liq,vol5:row.quote_vol5,vol60:row.quote_vol60,
    buys:row.quote_buys,sells:row.quote_sells,src:row.quote_source??'Live market'});
  add({at:row.price_at,mc:row.last_mcap_usd,price:row.last_price_usd,...context,src:'Token'});
  add({at:row.intel_at,mc:row.intel_mc,price:row.intel_price,liq:row.intel_liq,src:'Intel'});
  const gmgn = asJson<Raw>(row.gmgn) ?? {};
  const gmgnAt=stamp(row.gmgn_at), rugAt=stamp(row.rug_full_at);
  const ageValid=(at:number|null)=>at!=null&&at<=cutoff;
  const pct=(value:unknown)=>{const v=num(value);return v!=null&&v>=0&&v<=100?v/100:null;};
  const holderAt=ageValid(gmgnAt)?gmgnAt:ageValid(rugAt)?rugAt:null;
  const storedSocial=asJson<Raw>(row.token_socials)??{};
  const quoteSocial=asJson<Raw>(row.quote_socials)??{};
  const meta = {
    website:httpsUrl(row.website)??httpsUrl(quoteSocial.website)??httpsUrl(storedSocial.website),telegram:httpsUrl(row.telegram)??httpsUrl(quoteSocial.telegram)??httpsUrl(storedSocial.telegram),twitter:httpsUrl(row.twitter_url)??httpsUrl(quoteSocial.twitter)??httpsUrl(storedSocial.twitter),
    name:typeof row.name==='string'?row.name:null,image:httpsUrl(row.image_url),confidence:num(row.confidence),
    confidenceAt:stamp(row.last_checked_at)?new Date(stamp(row.last_checked_at)!).toISOString():null,
    holders:ageValid(gmgnAt)?num(gmgn.holderCount):ageValid(rugAt)?num(row.total_holders):null,
    smart:ageValid(gmgnAt)?num(gmgn.smartDegen):null,bundler:ageValid(gmgnAt)?num(gmgn.bundlerRate):null,
    insider:ageValid(gmgnAt)?num(gmgn.insiderRate):ageValid(rugAt)?pct(row.insider_supply_pct):null,
    dev:ageValid(gmgnAt)?num(gmgn.devHoldRate):null,top10:ageValid(gmgnAt)?num(gmgn.top10Rate):ageValid(rugAt)?pct(row.top10_pct):null,
    safety:ageValid(gmgnAt)?num(gmgn.safety):null,holderAt:holderAt?new Date(holderAt).toISOString():null,
    dex:typeof row.quote_dex==='string'?row.quote_dex:typeof row.dex_id==='string'?row.dex_id:null,
  };
  const demand = list(row.demand).map(r=>({at:stamp(r.at)!,block:stamp(r.block_time)!,id:r.wid}));
  const socials = list(row.socials).map(r=>({at:stamp(r.at)!,label:String(r.label),posts:num(r.posts)}));
  const quoteLinks=[httpsUrl(quoteSocial.twitter)?'X':null,httpsUrl(quoteSocial.telegram)?'Telegram':null,httpsUrl(quoteSocial.website)?'Website':null].filter(Boolean);
  if(quoteLinks.length&&stamp(row.quote_at))socials.push({at:stamp(row.quote_at)!,label:quoteLinks.join(' · '),posts:null});
  socials.sort((a,b)=>b.at-a.at);
  // A known recent holder reading may enrich a later market tick for evaluation,
  // but never a prior tick or a frozen confidence lock.
  const samples = [...byTime.entries()].filter(([at])=>at>=first).sort(([a],[b])=>a-b).map(([at,s])=>{
    if (!s.lock && holderAt!=null && holderAt<=at && at-holderAt<=15*60_000) {
      for (const k of ['holders','smart','bundler','insider','dev','top10','safety'] as const) s[k] ??= meta[k];
    }
    const buyers = demand.filter(x=>x.at<=at && x.block>=at-hour/2);
    if (buyers.length || (demand.length<128 && at >= cutoff-7*24*hour+hour/2)) {
      s.wallets = new Set(buyers.map(x=>x.id)).size;
      s.returning = new Set(buyers.filter(b=>demand.some(d=>d.id===b.id&&d.at<=at&&d.block<at-hour/2)).map(b=>b.id)).size;
    }
    const visible = socials.filter(x=>x.at<=at && x.at>=at-24*hour && x.label);
    if (visible.length) {
      s.social = [...new Set(visible.map(x=>x.label))].join(' · ');
      s.posts = visible.find(x=>x.posts!=null)?.posts ?? null;
    }
    return s;
  });
  // Keep historical evaluation inputs intact. Present only fresh ownership metadata.
  const display = current(gmgn,row.gmgn_at,cutoff);
  const ownership = {holders:display.holders,holderAt:display.holderAt?new Date(display.holderAt).toISOString():null,
    insider:display.insiderPct==null?null:display.insiderPct/100,top10:display.top10==null?null:display.top10/100};
  return [{mint:String(row.mint),symbol:String(row.ticker||row.symbol||String(row.mint).slice(0,6)),
    metadata:{...meta,...ownership,social:socials[0]?.label||null,socialAt:socials[0]?.at?new Date(socials[0].at).toISOString():null},samples,recorded:list(row.recorded).map(r=>({kind:r.kind as NonNullable<Series['recorded']>[number]['kind'],at:new Date(stamp(r.at)!).toISOString(),mc:Number(r.mc),reason:String(r.reason),prospective:r.prospective===true}))}];
}
