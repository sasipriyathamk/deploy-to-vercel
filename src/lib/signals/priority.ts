import {WALLET_ORIGIN_SQL} from "@/lib/sources/enabled";
import {CONF80_MIN_MCAP_USD,ENTRY_MAX_MCAP_USD} from "@/lib/market-bands";
import {DEAD_MC_USD} from "@/lib/logic/lifecycle";

export const RUNNER_FRESH_MS=2*3600000;
export const RUNNER_LIMIT=300;
export const OTHER_LIMIT=60;
// Aliases match both the running-token board and the entry desk.
export const RUNNER_QUOTE_JOIN_SQL=`CROSS JOIN LATERAL (SELECT v.mc,v.at FROM
  (VALUES (t.last_mcap_usd,t.price_at,1),(l.mcap_usd,l.price_at,2),(c.cur_mcap_usd,NULL::timestamptz,3)) v(mc,at,src)
  WHERE v.mc>0 ORDER BY v.at DESC NULLS LAST,v.src LIMIT 1) q`;
export const RUNNER_QUALIFICATION_SQL=`c.entry_mcap_usd BETWEEN ${CONF80_MIN_MCAP_USD} AND ${ENTRY_MAX_MCAP_USD}
  AND NOT COALESCE(c.relock,false) AND ${WALLET_ORIGIN_SQL}
  AND q.mc>=${DEAD_MC_USD} AND q.mc>c.entry_mcap_usd
  AND q.at>=c.locked_at AND q.at>=now()-make_interval(secs=>${RUNNER_FRESH_MS/1000}) AND q.at<=now()`;
