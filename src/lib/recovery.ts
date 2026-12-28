// One mint per Evidence request. The only interpolated columns are constants below.
const lockFields = ["liq_usd","safety","momentum","flow"] as const;
const tokenFields = ["liq_usd","price_usd","mcap_usd"] as const;
export type RecoveryClass = "at_lock" | "pre_lock_older" | "post_lock" | "missing";
export type Recovery = {
  field: string; value: number | null; source: "conf80_locks" | "capture_sources" | "token_score_history" | null;
  observed_at: string | null; class: RecoveryClass | null;
};

// Nearest previous, earliest subsequent and latest observation suffice for all rankings.
// Use PostgreSQL timestamps throughout, including sub-millisecond lock boundaries.
const history = [...lockFields,"price_usd","mcap_usd"].flatMap(field => {
  const score = ["safety","momentum","flow"].includes(field);
  return (["price_usd","mcap_usd"].includes(field) ? ["latest"] : score ? ["before","after"] : ["before","after","latest"]).map(mode=>{
    const order = mode==="after" ? "ASC" : "DESC";
    return `(SELECT '${field}' key, h.${field}::float8 value, 'token_score_history' source, h.observed_at
      FROM token_score_history h WHERE h.mint=t.mint AND h.observed_at<=now()
      AND h.${field} ${score ? "BETWEEN 0 AND 100" : "> 0 AND h."+field+" < 'Infinity'::float8"}
      ${mode==="latest" ? "" : "AND h.observed_at "+(mode==="after"?">":"<=")+" c.locked_at"}
      ORDER BY h.observed_at ${order},h.id ${order} LIMIT 1)`;
  });
}).join(" UNION ALL ");

// Kept separate from all trading and scoring queries. Never use mutable tokens as evidence.
// For an unlocked token the clock is undefined, so no lock-relative class is asserted.
export const recoveryJoin = `LEFT JOIN LATERAL (
  WITH wanted(field,key,at_entry) AS (VALUES
    ('entry_liq_usd','liq_usd',true),('entry_safety','safety',true),
    ('entry_momentum','momentum',true),('entry_flow','flow',true),
    ('last_price_usd','price_usd',false),('last_mcap_usd','mcap_usd',false),('last_liq_usd','liq_usd',false)
  ), evidence AS MATERIALIZED (
    ${history}
    UNION ALL
    SELECT v.key,v.value::float8,'conf80_locks',c.entry_gmgn_at
    FROM (VALUES ('safety',c.entry_safety),('momentum',c.entry_momentum),('flow',c.entry_flow)) v(key,value)
    WHERE c.entry_gmgn_at<=now() AND v.value BETWEEN 0 AND 100
    UNION ALL
    SELECT k.key, (r.parsed->>k.key)::float8, 'capture_sources',r.fetched_at
    FROM capture_snapshots s CROSS JOIN (VALUES ${tokenFields.map(key=>"('"+key+"')").join(",")}) k(key)
    JOIN capture_sources r ON r.snapshot_id=s.id AND r.mint=s.mint AND r.source=s.fields->k.key->>'s'
    WHERE s.mint=t.mint AND s.completed_at<=now() AND r.fetched_at<=now() AND r.status='ok'
      -- A late completion cannot turn an old fetch into a fresh observation.
      AND (c.locked_at IS NULL OR r.fetched_at>c.locked_at OR s.completed_at<=c.locked_at)
      AND s.fields->k.key->>'st'='landed' AND r.parsed->k.key=s.fields->k.key->'v'
      AND CASE WHEN jsonb_typeof(r.parsed->k.key)='number'
        THEN (r.parsed->>k.key)::numeric BETWEEN 1e-100 AND 1e100 ELSE false END
  )
  SELECT w.field,p.value,p.source,p.observed_at,p.class
  FROM wanted w LEFT JOIN LATERAL (
    SELECT x.*, CASE WHEN c.locked_at IS NULL THEN NULL
      WHEN x.observed_at>c.locked_at THEN 'post_lock'
      WHEN x.observed_at>=c.locked_at-interval '15 minutes' THEN 'at_lock'
      ELSE 'pre_lock_older' END class
    FROM evidence x WHERE x.key=w.key
    ORDER BY CASE WHEN NOT w.at_entry THEN 0
      WHEN x.observed_at BETWEEN c.locked_at-interval '15 minutes' AND c.locked_at THEN 0
      WHEN x.observed_at<c.locked_at THEN 1 ELSE 2 END,
      CASE WHEN w.at_entry AND x.observed_at>c.locked_at THEN x.observed_at END ASC,
      x.observed_at DESC,x.source,x.value LIMIT 1
  ) p ON true
  WHERE CASE w.field
    WHEN 'entry_liq_usd' THEN c.locked_at IS NOT NULL AND coalesce(c.entry_liq_usd,0)<=0
    WHEN 'last_price_usd' THEN coalesce(t.last_price_usd,0)<=0
    WHEN 'last_liq_usd' THEN coalesce(t.last_liq_usd,0)<=0
    WHEN 'last_mcap_usd' THEN coalesce(t.last_mcap_usd,0)<=0
    ELSE c.locked_at IS NOT NULL AND (
      c.entry_gmgn_at IS NULL OR c.entry_gmgn_at NOT BETWEEN c.locked_at-interval '15 minutes' AND c.locked_at
      OR CASE w.field WHEN 'entry_safety' THEN c.entry_safety WHEN 'entry_momentum' THEN c.entry_momentum ELSE c.entry_flow END IS NULL)
  END
) recovered ON true`;

export const recoveryProjection = `recovered.field,recovered.value,recovered.source,recovered.observed_at::text AS observed_at,
  CASE WHEN recovered.value IS NULL THEN 'missing' ELSE recovered.class END AS class`;
