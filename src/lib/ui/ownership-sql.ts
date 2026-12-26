import { sql } from "drizzle-orm";

// gmgn_at can advance on failure. Only the payload time proves a successful refresh.
const fresh = sql`CASE WHEN t.gmgn->>'at' ~ '^[0-9]{13}$' THEN
 (t.gmgn->>'at')::bigint BETWEEN extract(epoch FROM now())*1000-120000 AND extract(epoch FROM now())*1000 ELSE false END`;
export const activeHolders = sql`CASE WHEN (${fresh}) AND t.gmgn->>'holderCount' ~ '^[1-9][0-9]{0,14}$'
 THEN (t.gmgn->>'holderCount')::bigint END`;
function rate(key: "top10Rate" | "insiderRate") {
  const k = sql.raw(key === "top10Rate" ? "'top10Rate'" : "'insiderRate'");
  return sql`CASE WHEN (${fresh}) AND jsonb_typeof(t.gmgn->${k})='number'
 THEN CASE WHEN (t.gmgn->>${k})::numeric BETWEEN 0 AND 1 THEN (t.gmgn->>${k})::numeric*100 END END`;
}
export const activeTop10 = rate("top10Rate");
export const activeInsider = rate("insiderRate");
