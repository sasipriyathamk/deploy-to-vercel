import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { sql } from 'drizzle-orm';
import { afterAll,beforeAll,describe,expect,it } from 'vitest';
import { applyMigrations } from '@/lib/db/migrate';
import * as schema from '@/lib/db/schema';
import { asRows } from '@/lib/db/rows';
import { claimStage,settleStage,STAGES,LEASE_MS,SLOT_MS,MAX_ATTEMPTS } from '@/lib/stages/receipts';
import { PARSE_TYPES,SCORE_TYPES,TRACK_TYPES,replayLockStage } from '@/lib/stages/work';
import { claimJobs,enqueueJob } from '@/lib/db/repo';
import { syncConf80 } from '@/lib/conf80/book';
import { captureDiscoveryObservations } from '@/lib/stages/observation';

const client=new PGlite();
const db=drizzle(client,{schema});
const anchor=1_900_000_000_000;
beforeAll(async()=>await applyMigrations(db),120_000);
afterAll(async()=>await client.close(),60_000);

describe('Phase4 durable chain (local Postgres)',()=>{
  it('one ordered five-stage chain, CAS fences late attempts, retries after backoff, same-slot dedupe',async()=>{
    const c=(await claimStage(db,anchor))!;
    expect(c.stage).toBe(0);
    expect(await claimStage(db,anchor+1)).toBeNull();
    expect(await settleStage(db,c,null,anchor+1)).toBe(true);
    expect(await claimStage(db,anchor+2)).toBeNull();
    const retry=(await claimStage(db,anchor+15_001))!;
    expect(retry.stage).toBe(0); expect(retry.attempts).toBe(2);
    expect(await settleStage(db,c,{late:true},anchor+15_002)).toBe(false);
    expect(await settleStage(db,retry,{wallets:317},anchor+15_003)).toBe(true);
    for(let n=1;n<STAGES.length;n++){
      const next=(await claimStage(db,anchor+16_000+n))!;
      expect(next.stage).toBe(n);expect(next.run_id).toBe(c.run_id);
      expect(await settleStage(db,next,{n},anchor+17_000+n)).toBe(true);
    }
    expect(await claimStage(db,anchor+20_000)).toBeNull();
    const rows=asRows<{stage:number;status:string}>(await db.execute(sql`SELECT stage,status FROM keel_pipeline_stage_receipts WHERE run_id=${c.run_id}::bigint ORDER BY stage`));
    expect(rows).toEqual(STAGES.map((_,stage)=>({stage,status:'done'})));
  });
  it('expired lease recovers same receipt; terminal predecessor failure blocks successors and permits next slot',async()=>{
    let time=anchor+SLOT_MS;
    const first=(await claimStage(db,time))!;
    expect(first.stage).toBe(0);
    let current=first;
    for(let n=2;n<=MAX_ATTEMPTS;n++){
      time+=LEASE_MS+1;
      current=(await claimStage(db,time))!;
      expect(current.run_id).toBe(first.run_id);expect(current.attempts).toBe(n);
      expect(await settleStage(db,first,{late:true},time)).toBe(false);
    }
    time+=LEASE_MS+1;
    const next=(await claimStage(db,time))!;
    expect(next.run_id).not.toBe(first.run_id);
    const rows=asRows<{status:string}>(await db.execute(sql`SELECT status FROM keel_pipeline_stage_receipts WHERE run_id=${first.run_id}::bigint ORDER BY stage`));
    expect(rows.map(r=>r.status)).toEqual(['failed','blocked','blocked','blocked','blocked']);
  });
  it('filtered PARSE cannot steal Phase1 reserved overdue T60; TRACK still claims it',async()=>{
    for(let n=0;n<12;n++) await enqueueJob(db,'parse_rpc',{partition:n},new Date(Date.now()-40*60_000));
    await enqueueJob(db,'recheck_t60',{partition:'overdue'},new Date(Date.now()-50*60_000));
    const parse=await claimJobs(db,12,PARSE_TYPES);
    expect(parse).toHaveLength(12);
    expect(parse.every(j=>j.type==='parse_rpc')).toBe(true);
    const track=await claimJobs(db,12,TRACK_TYPES);
    expect(track.map(j=>j.type)).toEqual(['recheck_t60']);
  });
  it('partitions exact existing queue types; unselected and delayed jobs remain pending',async()=>{
    for(const type of [...PARSE_TYPES,...SCORE_TYPES,...TRACK_TYPES]) await enqueueJob(db,type,{phase4:true},new Date(0));
    await enqueueJob(db,'parse_rpc',{future:true},new Date(Date.now()+3_600_000));
    expect((await claimJobs(db,50,PARSE_TYPES)).map(j=>j.type).sort()).toEqual([...PARSE_TYPES].sort());
    expect((await claimJobs(db,50,SCORE_TYPES)).map(j=>j.type)).toEqual([...SCORE_TYPES]);
    expect((await claimJobs(db,50,TRACK_TYPES)).map(j=>j.type).sort()).toEqual([...TRACK_TYPES].sort());
    expect(await claimJobs(db,50,[])).toEqual([]);
    expect(asRows(await db.execute(sql`SELECT id FROM pipeline_jobs WHERE status='pending' AND payload->>'future'='true'`))).toHaveLength(1);
  });
});

describe('bounded same-input Conf80 lock replay',()=>{
  it('uses the original immutable lock path on 12 deterministic boundary/veto cases',async()=>{
    const fixtures=[
      ['pass',85,40_000,20,0,0],['floor',80,40_000,20,0,0],['above',81,40_000,20,0,0],
      ['low_mc',90,9_500,20,0,0],['unknown_mc',90,null,20,0,0],['top10',90,40_000,51,0,0],
      ['insider',90,40_000,20,1,40],['stale_mc',90,40_000,20,0,0],['rug',90,40_000,20,0,0],
      ['holders_unknown',90,40_000,null,0,0],['min_mc',90,11_000,20,0,0],['low_conf',79,40_000,20,0,0],
    ] as const;
    for(const lane of ['before','after']) for(const [key,confidence,mc,top10,insiders,share] of fixtures){
      const isStale=key==='stale_mc';
      await db.execute(sql`INSERT INTO tokens(mint,symbol,status,score,confidence,last_mcap_usd,last_price_usd,last_checked_at,price_at,pair_created_at,top10_pct,rug_insiders,insider_supply_pct,rugcheck_normalised)
        VALUES(${lane+'_'+key},${key},'watching',90,${confidence},${mc},0.00001,now()-(${isStale?120:1}*interval '1 minute'),now()-(${isStale?120:1}*interval '1 minute'),now()-interval '5 hours',${top10},${insiders},${share},${key==='rug'?100:0})`);
    }
    // Both lanes begin with identical inputs. Execute the unchanged baseline path once;
    // isolate second lane via SQL transaction rollback and compare the candidate export.
    const rollback=new Error('fixture rollback');
    const capture=async(fn:typeof syncConf80)=>{
      let rows:{mint:string;entry_confidence:unknown;entry_mcap_usd:unknown}[]=[];
      try {await db.transaction(async tx=>{
        await fn(tx as unknown as typeof db);
        rows=asRows(await tx.execute(sql`SELECT mint,entry_confidence,entry_mcap_usd FROM conf80_locks ORDER BY mint`));
        throw rollback;
      });}catch(error){if(error!==rollback)throw error;}
      return rows;
    };
    const original=await capture(syncConf80);
    const candidate=await capture(replayLockStage);
    expect(candidate).toEqual(original);
    expect(original.filter(r=>r.mint.startsWith('before_')).map(r=>r.mint)).toEqual(['before_above','before_min_mc','before_pass']);
    expect(original.filter(r=>r.mint.startsWith('after_')).map(r=>r.mint)).toEqual(['after_above','after_min_mc','after_pass']);
    await db.execute(sql`UPDATE tokens SET sniper_hold=true,sniper_hold_mcap_usd=2500 WHERE mint='before_unknown_mc'`);
    expect(await captureDiscoveryObservations(db)).toBe(24);
    expect(await captureDiscoveryObservations(db)).toBe(0);
    const held=asRows<Record<string,unknown>>(await db.execute(sql`SELECT * FROM keel_discovery_observations WHERE mint='before_unknown_mc'`))[0]!;
    expect(held).toMatchObject({sniper_hold:true,held_mcap_usd:2500,current_mcap_usd:null,current_liq_usd:null,quote_state:'missing'});
    expect(asRows(await db.execute(sql`SELECT mint FROM conf80_locks`))).toEqual([]);
  });
});
