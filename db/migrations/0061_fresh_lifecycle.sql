-- Independent Fresh sessions and sampled observations survive lock retention.
CREATE TABLE IF NOT EXISTS fresh_lifecycle_entries (
 mint text NOT NULL, locked_at timestamptz NOT NULL, symbol text, tagged boolean NOT NULL,
 entry_mcap_usd float8, entry_price_usd float8, entry_liq_usd float8, entry_confidence int,
 pre_at timestamptz, pre_dex text, pre_migrated boolean, pre_gmgn_at timestamptz, pre_gmgn_exchange text, prior_pool boolean NOT NULL,
 entry_snapshot jsonb, entry_gmgn jsonb, peak_mc float8, peak_price float8, peak_at timestamptz,
 PRIMARY KEY(mint,locked_at)
);
CREATE INDEX IF NOT EXISTS fresh_entries_lock_idx ON fresh_lifecycle_entries(locked_at DESC);
CREATE TABLE IF NOT EXISTS fresh_lifecycle_quotes (
 mint text NOT NULL, locked_at timestamptz NOT NULL, observed_at timestamptz NOT NULL, source text NOT NULL,
 dex text, pair_created_at timestamptz, pool text, mc float8, price float8, liq float8, vol5 float8, vol60 float8, buys int, sells int,
 PRIMARY KEY(mint,locked_at,observed_at,source)
);
INSERT INTO fresh_lifecycle_entries (mint,locked_at,symbol,tagged,entry_mcap_usd,entry_price_usd,entry_liq_usd,entry_confidence,pre_at,pre_dex,pre_migrated,pre_gmgn_at,pre_gmgn_exchange,prior_pool,entry_snapshot,entry_gmgn,peak_mc,peak_price,peak_at)
 SELECT c.mint,c.locked_at,t.symbol,COALESCE(c.pre_graduation,false),c.entry_mcap_usd,c.entry_price_usd,c.entry_liq_usd,c.entry_confidence,p.checked_at,p.snap->>'dexId',COALESCE(p.snap->>'migrated','false')='true',g.observed_at,g.metrics->>'exchange',
 EXISTS(SELECT 1 FROM token_checks ch WHERE ch.mint=c.mint AND ch.checked_at<=c.locked_at AND (ch.payload->'snap'->>'dexId' IN ('pumpswap','pump_amm','raydium','meteora','orca') OR ch.payload->'snap'->>'migrated'='true')),
 CASE WHEN p.checked_at>=c.locked_at-interval '15 minutes' THEN p.snap END,
 CASE WHEN g.observed_at>=c.locked_at-interval '15 minutes' THEN g.metrics END,c.peak_mcap_usd,c.peak_price_usd,c.peak_at FROM conf80_locks c JOIN tokens t ON t.mint=c.mint
 LEFT JOIN LATERAL (SELECT checked_at,payload->'snap' snap FROM token_checks WHERE mint=c.mint AND checked_at<=c.locked_at AND payload->'snap'->>'dexId' IS NOT NULL ORDER BY checked_at DESC LIMIT 1) p ON true
 LEFT JOIN LATERAL (SELECT observed_at,metrics FROM token_score_history WHERE mint=c.mint AND observed_at<=c.locked_at AND metrics->>'exchange' IS NOT NULL ORDER BY observed_at DESC LIMIT 1) g ON true
 WHERE (c.pre_graduation OR (t.graduated IS FALSE AND lower(COALESCE(t.dex_id,'')) IN ('pumpfun','pump.fun','meteoradbc','launchlab','raydium_launchlab'))) AND (t.discovery_source IS NULL OR EXISTS (SELECT 1 FROM raw_events r JOIN wallets w ON w.address=r.wallet WHERE r.mint=t.mint AND r.side='buy' AND COALESCE(r.err,false)=false))
 ON CONFLICT DO NOTHING;
INSERT INTO fresh_lifecycle_quotes(mint,locked_at,observed_at,source,dex,pair_created_at,pool,mc,price,liq,vol5,vol60,buys,sells)
 SELECT e.mint,e.locked_at,ch.checked_at,'dex_check',s->>'dexId',
 CASE WHEN s->>'pairCreatedAt' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T' THEN (s->>'pairCreatedAt')::timestamptz END,s->>'poolAddress',
 CASE WHEN jsonb_typeof(s->'mcapUsd')='number' THEN (s->>'mcapUsd')::float8 END,CASE WHEN jsonb_typeof(s->'priceUsd')='number' THEN (s->>'priceUsd')::float8 END,CASE WHEN jsonb_typeof(s->'liqUsd')='number' THEN (s->>'liqUsd')::float8 END,CASE WHEN jsonb_typeof(s->'volM5')='number' THEN (s->>'volM5')::float8 END,CASE WHEN jsonb_typeof(s->'volH1')='number' THEN (s->>'volH1')::float8 END,
 CASE WHEN jsonb_typeof(s->'buysM5')='number' THEN (s->>'buysM5')::int END,CASE WHEN jsonb_typeof(s->'sellsM5')='number' THEN (s->>'sellsM5')::int END
 FROM fresh_lifecycle_entries e JOIN token_checks ch ON ch.mint=e.mint AND ch.checked_at>=e.locked_at
 CROSS JOIN LATERAL (SELECT ch.payload->'snap' s) q
 WHERE jsonb_typeof(s->'mcapUsd')='number' AND (s->>'mcapUsd')::float8>0
 ON CONFLICT DO NOTHING;
INSERT INTO fresh_lifecycle_quotes(mint,locked_at,observed_at,source,dex,mc)
 SELECT e.mint,e.locked_at,h.observed_at,'gmgn_history',h.metrics->>'exchange',h.mcap_usd
 FROM fresh_lifecycle_entries e JOIN token_score_history h ON h.mint=e.mint AND h.observed_at>=e.locked_at
 WHERE h.mcap_usd>0 AND h.metrics->>'exchange' IS NOT NULL ON CONFLICT DO NOTHING;
