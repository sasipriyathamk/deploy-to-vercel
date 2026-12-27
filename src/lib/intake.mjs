export const lockSourceSql = `coalesce((
    select case when bool_or(w.role is distinct from 'sniper_source') then 'tracked'
             when count(*)>0 then 'sniper_source' end
    from public.raw_events r join public.wallets w on w.address=r.wallet
    where r.mint=u.mint and not r.err and r.side='buy'
      and r.ingested_at<=u.locked_at and r.block_time<=u.locked_at
      and w.enabled and w.created_at<=u.locked_at
      and not exists (select from pipzo.selected_wallets s where s.address=r.wallet and not s.enabled)
  ),'unverified')`;

// All ingestion stays inside Postgres. Never round-trip cursor timestamps through JS.
export const intakeSql = `
with c as materialized (
  select i.* from keel_intake_cursor i
  join keel_agent a on a.id=i.id
  where i.id=1 and a.owner=$1 and a.lease_until>now() for update of i
), forward_page as materialized (
  select l.mint,l.locked_at,l.symbol from c
  cross join lateral (
    select mint,locked_at,symbol from public.conf80_locks
    where (locked_at,mint)>(c.watermark,c.last_mint) and locked_at<=now()
    order by locked_at,mint limit 100
  ) l
), overlap_page as (
  select l.mint,l.locked_at,l.symbol from c join public.conf80_locks l
    on l.locked_at>=greatest(c.start_at,c.watermark-interval '5 minutes')
    and (l.locked_at,l.mint)<=(c.watermark,c.last_mint)
), audit_page as materialized (
  -- A separate rotating keyset page recovers commits older than the overlap.
  select l.mint,l.locked_at,l.symbol from c
  cross join lateral (
    select mint,locked_at,symbol from public.conf80_locks
    where (locked_at,mint)>(c.reconcile_at,c.reconcile_mint)
      and locked_at<c.watermark-interval '5 minutes'
    order by locked_at,mint limit 100
  ) l
), page as (
  select * from forward_page union select * from overlap_page union select * from audit_page
), unseen as materialized (
  select p.*, (extract(epoch from p.locked_at)*1000000)::bigint as lock_id
  from page p where not exists (
    select from keel_candidates k where k.mint=p.mint
      and k.lock_id=(extract(epoch from p.locked_at)*1000000)::bigint
  )
), tagged as (
  select u.*,${lockSourceSql} as source from unseen u
), added as (
  insert into keel_candidates(mint,lock_id,locked_at,symbol,source,status,next_check)
  select mint,lock_id,locked_at,symbol,source,
    case when source='tracked' then 'Queued' else 'Review' end,
    case when source='tracked' then locked_at end
  from tagged on conflict(mint,lock_id) do nothing returning source
), last_forward as (
  select * from forward_page order by locked_at desc,mint desc limit 1
), last_audit as (
  select * from audit_page order by locked_at desc,mint desc limit 1
)
update keel_intake_cursor i set
  watermark=coalesce(f.locked_at,c.watermark),last_mint=coalesce(f.mint,c.last_mint),
  reconcile_at=coalesce(r.locked_at,c.start_at),reconcile_mint=coalesce(r.mint,'')
from c left join last_forward f on true left join last_audit r on true
where i.id=c.id returning (select count(*)::int from added) added,
  ((select count(*) from keel_candidates where status='Review') +
   (select count(*) from added where source<>'tracked'))::int review`;

export const dueSql = `
with expired as (
 update keel_candidates k set status='Expired',next_check=null
 where next_check is not null and (locked_at<=now()-interval '90 minutes'
   or not exists (select from public.conf80_locks l where l.mint=k.mint and l.locked_at=k.locked_at))
 returning mint
), pending as (
 -- 0074 caps the physical counter at four. Recover extended checks from
 -- the exact journal row committed atomically with this candidate.
 select k.*, case when k.attempts < 4 then k.attempts else (
   select (e->'facts'->>'attempt')::int from keel_cycles j
   cross join lateral jsonb_array_elements(j.decisions) e
   where j.id=k.last_cycle and e->>'mint'=k.mint
     and e->'facts'->>'lockId'=k.lock_id::text and e->>'kind'='Wait'
   limit 1
 ) end as checks_done
 from keel_candidates k join public.conf80_locks l using(mint,locked_at)
 where k.next_check<=now() and k.locked_at>now()-interval '90 minutes'
 and k.source='tracked'
), due as materialized (
 select * from pending where checks_done < 8
), batch as (
 (select * from due where attempts>0 order by next_check,mint limit 6)
 union all
 (select * from due where attempts=0 order by next_check,mint limit 18)
 order by attempts desc,next_check,mint limit 18
)
select b.mint,b.symbol,b.lock_id::text as "lockId",b.source,
 floor(extract(epoch from b.locked_at)*1000)::bigint::text as "lockedMs",
 b.checks_done as attempts,b.last_reason as "previousReason",b.last_code as "previousCode", b.last_liq as "previousLiquidity",
 (select count(distinct r.wallet)::int from public.raw_events r
   join public.wallets w on w.address=r.wallet and w.enabled and w.role is distinct from 'sniper_source'
   -- Keel tracks public.wallets. A disabled Pipzo override vetoes participation.
   -- Anchor the ten-minute evidence window to this lock, never to a later retry.
   where w.created_at<=b.locked_at
   and not exists (select from pipzo.selected_wallets s where s.address=r.wallet and not s.enabled)
   and r.mint=b.mint and not r.err and r.side='buy'
   and r.block_time between b.locked_at-interval '10 minutes' and b.locked_at
   and r.ingested_at<=b.locked_at) as wallets
from batch b order by b.next_check,b.mint`;

export async function loadLocks(query, owner) {
  const [stats] = await query(intakeSql, [owner]);
  if (!stats) throw Error("Missing intake lease or cursor");
  const rows = await query(dueSql);
  return {
    stats,
    rows: rows.map(({lockedMs, attempts, ...r}) => ({
      ...r, origin: "Keel lock", firstSeen: Number(lockedMs), walletsAt: Number(lockedMs), attempt: attempts + 1,
    })),
  };
}

// Consume the decisions already sent for the journal. No second payload or partial save.
export const saveSql = `
with saved as (
 update keel_agent set state=$1::jsonb,owner=null,lease_until=null
 where id=1 and owner=$2 and lease_until>now() returning $2::uuid as owner
), journal as (
 insert into keel_cycles(id,mode,issues,decisions)
 select owner,$3,$4::jsonb,$5::jsonb from saved returning id,decisions
), applied as (
 update keel_candidates k set
  attempts=least(4,(e->'facts'->>'attempt')::int), last_cycle=j.id,
  status=case when e->>'kind'='Wait' and not coalesce((e->>'retry')::boolean,false)
              then 'Expired' else e->>'kind' end,
  next_check=case when (e->>'retry')::boolean then to_timestamp((e->>'nextCheck')::double precision/1000) end,
  last_liq=(e->'facts'->>'liq')::double precision,
  last_reason=e->>'reason',last_code=e->'facts'->>'quoteCode'
 from journal j cross join lateral jsonb_array_elements(j.decisions) e
 where k.mint=e->>'mint' and k.lock_id=(e->'facts'->>'lockId')::bigint
 returning k.mint
)
select id from journal`;
