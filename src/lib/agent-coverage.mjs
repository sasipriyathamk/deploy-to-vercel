// Only fill holes. Never replace a measured zero with a healthier fallback.
const fields = ["price", "mc", "liq", "age", "buys", "sells", "volume", "change", "hour"];
const finite = Number.isFinite;
const missing = (q) => fields.filter((k) => !finite(q[k]));
const ttl = 120000;

// One small indexed query for the entire fallback batch. GMGN has an
// independent observation clock, even if last_checked_at just advanced.
export const cachedMarketsSql = `
with requested as (select unnest($1::text[]) mint, to_timestamp($2::float8/1000) cutoff)
select r.mint,'tokens' as origin, extract(epoch from t.last_checked_at)*1000 as ms,
 t.last_price_usd price,t.last_mcap_usd mc,t.last_liq_usd liq,t.last_vol_h1 volume,
 t.last_buys_m5 buys,t.last_sells_m5 sells,t.last_price_change_h1 as hour,
 floor(extract(epoch from (cutoff-t.pair_created_at))/60) age, null::text as change
from requested r join public.tokens t using(mint)
where t.last_checked_at between cutoff-interval '120 seconds' and cutoff
union all
select r.mint,'diamond_market_samples',extract(epoch from d.observed_at)*1000,
 d.price,d.mc,d.liq,d.vol60,d.buys,d.sells,null,null,null
from requested r cross join lateral (
 select observed_at,price,mc,liq,vol60,buys,sells from public.diamond_market_samples
 where mint=r.mint and observed_at between cutoff-interval '120 seconds' and cutoff
 order by observed_at desc limit 1
) d
union all
select r.mint,'tokens.gmgn',extract(epoch from t.gmgn_at)*1000,
 null,null,null,null,null,null,null,null,t.gmgn->>'change5m'
from requested r join public.tokens t using(mint)
where t.gmgn_at between cutoff-interval '120 seconds' and cutoff`;

export async function candidateQuotes(list, quotes, diagnostics, api, now) {
  const result = new Map();
  const needed = [];
  for (const c of list) {
    const dex = quotes[c.mint];
    const q = { ...dex, mint: c.mint, field_sources: {}, used_cache: false, cache_age_sec: null };
    for (const k of fields) if (finite(q[k])) q.field_sources[k] = "dexscreener";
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
  function fill(q, row, source, age) {
    if (!row || row.mint !== q.mint || (q.pair && row.pair && q.pair !== row.pair)) return;
    for (const k of missing(q)) {
      // A mint can migrate between pools. A mint-only timestamp cannot age a live pair.
      if (k === "age" && (!row.pair || (q.pair && row.pair !== q.pair))) continue;
      const raw = row[k];
      if (k === "age" && +raw < 0) continue;
      if (typeof raw !== "number" && !(typeof raw === "string" && raw.trim())) continue;
      if (!finite(+raw)) continue;
      q[k] = +raw;
      q.field_sources[k] = source;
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
            fill(q, await api.secondary(q.mint, q.pair), "geckoterminal");
          } catch (e) {
            q.secondary_error = e?.message === "HTTP 429" ? "RATE_LIMIT" : "UNAVAILABLE";
          }
        }
      }),
    );
  const ids = needed.filter((q) => missing(q).length).map((q) => q.mint);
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
  const pools = needed.filter(q => q.pair && !finite(q.age));
  if (pools.length && api.poolAges) {
    try {
      for (const row of await api.poolAges(pools, now)) {
        const q = result.get(row.mint);
        const ms = Number(row.created);
        const observed = Number(row.observed);
        if (!q?.pair || row.pair !== q.pair || !finite(ms) || ms <= 0 ||
            !finite(observed) || observed < ms || observed > now) continue;
        fill(q, { mint: q.mint, pair: q.pair, age: Math.floor((now - ms) / 60000) },
          "fresh_lifecycle_quotes", (now - Number(row.observed)) / 1000);
      }
    } catch {
      for (const q of pools) q.cache_error = "POOL_AGE_UNAVAILABLE";
    }
  }
  for (const q of result.values()) q.missing_fields = missing(q);
  return result;
}
