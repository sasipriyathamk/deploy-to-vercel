with events as materialized (select l.locked_at,h.observed_at t,l.mint,h.mcap_usd mc,g,
json_build_array(h.mcap_usd,h.liq_usd,h.momentum,h.buy_pressure,h.vol_mcap,h.change_1h,h.confidence) x
from conf80_locks l cross join (values (0),(30)) v(g)
cross join lateral (select * from token_score_history where mint=l.mint and observed_at between locked_at+g*interval '1 min' and locked_at+case when g=0 then interval '30 min' else interval '75 min' end and price_usd>0 and mcap_usd>0 and confidence is not null order by observed_at,id limit 1) h
where locked_at between '2026-12-18 00:00Z' and '2026-12-27 19:00Z' and h.observed_at<='2026-12-27 13:00Z' and (h.observed_at<'2026-12-24 18:00Z' or locked_at>='2026-12-25 00:00Z'))
select json_agg(json_build_array(g,locked_at>='2026-12-25 00:00Z',x,win,crash,triple,five,minutes)) a from events e cross join lateral(
select coalesce((array_agg(r>=2 order by o) filter(where r>=2 or r<=0.5))[1],false) win,min(r)<=0.3 crash,max(r)>=3 triple,max(r)>=5 five,round(extract(epoch from (min(o) filter(where r>=2)-t))/60) minutes from (
select observed_at o,d.mc/e.mc r,observed_at-lag(observed_at,1,t) over(order by observed_at) gap from diamond_market_samples d where d.mint=e.mint and observed_at>t and observed_at<=t+interval '6h') z having max(gap)<=interval '15min' and max(o)>=t+interval '345min') p