-- Retain rejected provider quotes and the original record from the verified LADA incident.
CREATE TABLE IF NOT EXISTS market_quote_quarantine (
 mint text NOT NULL, observed_at timestamptz NOT NULL, source text NOT NULL, reason text NOT NULL,
 price_usd float8, mcap_usd float8, baseline_price float8, baseline_mcap float8,
 payload jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(mint,observed_at,source)
);
INSERT INTO market_quote_quarantine(mint,observed_at,source,reason,price_usd,mcap_usd,baseline_price,baseline_mcap,payload)
 SELECT t.mint,t.ath_at,'historical_unverified','Unsupported extreme spike: recorded price and cap were over 8,000x the independently recorded candle high',t.ath_price_usd,t.ath_mcap_usd,t.last_price_usd,t.last_mcap_usd,jsonb_build_object('token_ath_at',t.ath_at,'token_ath_gain',t.ath_gain_pct,'lock',to_jsonb(c),'lifecycle',to_jsonb(l),'tracker',to_jsonb(p))
 FROM tokens t LEFT JOIN conf80_locks c USING(mint) LEFT JOIN token_lifecycle l USING(mint) LEFT JOIN price_tracker p USING(mint)
 WHERE t.mint='25JUPL6ksapY1iCLWkFcSaXaA6Ar3W7JDCdPjeSApump' AND t.ath_price_usd=0.1208 AND t.ath_at='2026-12-19T15:48:04.405Z'::timestamptz ON CONFLICT DO NOTHING;
UPDATE tokens t SET ath_price_usd=p.high_usd,ath_mcap_usd=p.high_usd*(t.entry_mcap_usd/t.entry_price_usd),ath_at=p.high_at,
 ath_gain_pct=(p.high_usd/t.entry_price_usd-1)*100
 FROM price_tracker p WHERE t.mint=p.mint AND t.mint='25JUPL6ksapY1iCLWkFcSaXaA6Ar3W7JDCdPjeSApump' AND t.ath_price_usd=0.1208 AND t.ath_at='2026-12-19T15:48:04.405Z'::timestamptz AND p.high_usd BETWEEN 0.00001385 AND 0.00002;
UPDATE conf80_locks c SET peak_price_usd=p.lock_high_usd,peak_mcap_usd=p.lock_high_usd*(c.entry_mcap_usd/c.entry_price_usd),peak_at=p.lock_high_at,
 peak_gain_pct=(p.lock_high_usd/c.entry_price_usd-1)*100,hit_2x_at=CASE WHEN hit_2x_at='2026-12-19T15:48:04.405Z'::timestamptz THEN NULL ELSE hit_2x_at END
 FROM price_tracker p WHERE c.mint=p.mint AND c.mint='25JUPL6ksapY1iCLWkFcSaXaA6Ar3W7JDCdPjeSApump' AND c.peak_price_usd=0.1208 AND c.peak_at='2026-12-19T15:48:04.405Z'::timestamptz AND p.lock_high_usd BETWEEN 0.00001386 AND 0.00002;
UPDATE token_lifecycle l SET stage='active',peak_mc_usd=c.peak_mcap_usd,peak_at=c.peak_at,time_to_peak_minutes=extract(epoch FROM c.peak_at-c.locked_at)/60,drawdown_from_peak_pct=greatest(0,100*(1-t.last_mcap_usd/NULLIF(c.peak_mcap_usd,0))),ended_at=NULL,thesis='Previous extreme quote quarantined. Lifecycle recalculates from retained evidence.',
 memory=jsonb_build_object('milestones',COALESCE((SELECT jsonb_agg(m ORDER BY m->>'at') FROM jsonb_array_elements(l.memory->'milestones') m WHERE (m->>'at')::timestamptz<'2026-12-19T15:48:04.405Z'::timestamptz),'[]'::jsonb),'lockEntryMcap',c.entry_mcap_usd,'postLockPeakMc',c.peak_mcap_usd,'currentMcap',t.last_mcap_usd,'cursor',jsonb_build_object('swingHigh',c.peak_mcap_usd,'lastMcap',t.last_mcap_usd,'lastConfidence',t.confidence,'inDip',false))
 FROM conf80_locks c JOIN tokens t USING(mint) WHERE l.mint=c.mint AND l.mint='25JUPL6ksapY1iCLWkFcSaXaA6Ar3W7JDCdPjeSApump' AND l.peak_mc_usd=120654349 AND c.peak_price_usd<0.00002;
