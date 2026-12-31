import {marketReceipt,validMarketReceipt} from "./logic/market-receipt.mjs";
// Only fill holes. Never replace a measured zero with a healthier fallback.
const fields = ["price", "mc", "liq", "age", "buys", "sells", "volume", "change", "hour"];
const finite = Number.isFinite;
const missing = (q) => fields.filter((k) => !finite(q[k]));
const ttl = 120000;

// One small indexed query for the entire fallback batch. GMGN has an
// independent observation clock, even if last_checked_at just advanced.
export const cachedMarketsSql = `
with requested as (select unnest($1::text[]) mint, to_timestamp($2::float8/1000) cutoff)
select r.mint,'tokens.market_receipt' as origin,
 (t.market_receipt->>'observedAt')::float8 as ms,
 t.market_receipt->>'pool' as pair,
 t.market_receipt as receipt,
 null::float8 price,null::float8 mc,null::float8 liq,
 (t.market_receipt#>>'{fields,volH1}')::float8 volume,
 null::float8 buys,null::float8 sells,(t.market_receipt#>>'{fields,changeH1}')::float8 AS "hour",
 null::float8 age,null::float8 change
from requested r join public.tokens t using(mint)
where t.market_receipt->>'scope'='pool' AND t.market_receipt->>'mint'=r.mint
 AND t.market_receipt->>'baseMint'=r.mint
 AND t.mcap_at between cutoff-interval '120 seconds' and cutoff`;

export async function candidateQuotes(list, quotes, diagnostics, api, now) {
  const result = new Map();
  const needed = [];
  for (const c of list) {
    const dex = quotes[c.mint];
    const q = { ...dex, mint: c.mint, field_sources: {}, field_receipts:{}, used_cache: false, cache_age_sec: null };
    const received=Date.now();
    // Network result from the exact provider request. A missing pool is not verified pair identity.
    q.market_receipt=dex?.pair&&dex.mint===c.mint?marketReceipt({mint:c.mint,baseMint:dex.mint,pool:dex.pair,source:"dexscreener",observedAt:dex.receivedAt??received,receivedAt:dex.receivedAt??received,capOrigin:"dexscreener.marketCap",price:q.price,mc:q.mc,liq:q.liq,volH1:q.volume,changeH1:q.hour}):null;
    for (const k of fields) if (finite(q[k])) {q.field_sources[k] = "dexscreener";if(q.market_receipt)q.field_receipts[k]=provenance(q.market_receipt);}
    result.set(c.mint, q);
    const code = diagnostics[c.mint] || "NO_PAIR";
    if (c.source === "sniper_source" || c.status === "Review") continue;
    if (
      (!dex && ["NO_PAIR", "RATE_LIMIT", "TIMEOUT", "NETWORK_ERROR", "HTTP_429"].includes(code)) ||
      (dex && (!finite(q.change) || !finite(q.age)))
    ) {
      q.initial_quote_code = !dex ? code : !finite(q.change) ? "MISSING_CHANGE" : "MISSING_AGE";
      needed.push(q);
    }
  }
  function provenance(r){return {source:r.source,mint:r.mint,pool:r.pool,observedAt:r.observedAt,receivedAt:r.receivedAt,clockKind:r.clockKind,status:"valid"};}
  function fill(q, row, source, age) {
    if (!row || row.mint !== q.mint || typeof row.pair!=="string" || !row.pair || (q.pair && q.pair !== row.pair)) return;
    const rawNum=k=>typeof row[k]==="number"||typeof row[k]==="string"&&row[k].trim()?Number(row[k]):null;
    const observed=row.receivedAt??Date.now();
    const rr=age==null?marketReceipt({mint:q.mint,baseMint:row.mint,pool:row.pair,source,observedAt:observed,receivedAt:observed,capOrigin:source+".marketCap",price:rawNum("price"),mc:rawNum("mc"),liq:rawNum("liq"),volH1:rawNum("volume"),changeH1:rawNum("hour")}):row.receipt;
    if(!validMarketReceipt(rr,q.mint,Date.now(),age==null?120000:ttl)||rr.pool!==row.pair)return;
    // One source must supply the whole core tuple; cached evidence never authorizes an entry.
    if(!q.market_receipt&&age==null&&rr.fields.price>0&&rr.fields.mc>0&&rr.fields.liq!==null){
      for(const k of ["price","mc","liq"]){q[k]=rr.fields[k];q.field_sources[k]=source;q.field_receipts[k]=provenance(rr);}
      q.market_receipt=rr;
    }
    for (const k of missing(q)) {
      if(["price","mc","liq"].includes(k))continue;
      // A mint can migrate between pools. A mint-only timestamp cannot age a live pair.
      if (k === "age" && (age != null || !row.pair || (!q.pair && q.field_sources.price === "dexscreener"))) continue;
      const raw = row[k];
      if (k === "age" && +raw < 0) continue;
      if (typeof raw !== "number" && !(typeof raw === "string" && raw.trim())) continue;
      if (!finite(+raw)) continue;
      q[k] = +raw;
      q.field_sources[k] = source; q.field_receipts[k]=provenance(rr);
      if (age != null) {
        q.used_cache = true;
        q.cache_age_sec = Math.max(q.cache_age_sec ?? 0, age);
      }
    }
    if (!q.pair && row.pair) q.pair = row.pair;
  }
  // Bound secondary calls to three concurrent workers on the <=18 due locks.
  const queue = needed.slice();
  if (api.secondary)
    await Promise.all(
      Array.from({ length: Math.min(3, queue.length) }, async () => {
        while (queue.length) {
          const q = queue.shift();
          try {
            fill(q, await api.secondary(q.mint, q.pair, now), "geckoterminal");
          } catch (e) {
            q.secondary_error = e?.message === "HTTP 429" ? "RATE_LIMIT" : "UNAVAILABLE";
          }
        }
      }),
    );
  const ids = needed.filter((q) => missing(q).some(k => k !== "age")).map((q) => q.mint);
  if (ids.length && api.cached) {
    try {
      const rows = await api.cached(ids, now);
      for (const row of rows.toSorted((a, b) => Number(b.ms) - Number(a.ms))) {
        const age = now - Number(row.ms);
        if (ids.includes(row.mint) && age >= 0 && age <= ttl)
          fill(result.get(row.mint), row, row.origin, age / 1000);
      }
    } catch {
      for (const mint of ids) result.get(mint).cache_error = "UNAVAILABLE";
    }
  }
  for (const q of result.values()) {
    const r=q.market_receipt;
    const valid=validMarketReceipt(r,q.mint,Date.now(),120000)&&r.pool===q.pair&&r.fields.price===q.price&&r.fields.mc===q.mc&&r.fields.liq===q.liq;
    q.market_provenance=valid?"verified":"unverified";
    if(!valid){q.liq=null;q.field_sources.liq="unverified";delete q.field_receipts.liq;} // gate sees explicit missing, never fabricated 0
    q.missing_fields=missing(q);
  }
  return result;
}
