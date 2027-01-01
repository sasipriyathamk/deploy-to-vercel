import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import type { AppDb } from '@/lib/db';
import * as repo from '@/lib/db/repo';
import { newQueueTiming,processQueue } from '@/lib/pipeline';
vi.mock('@/lib/db/repo',async orig=>({...await orig<typeof import('@/lib/db/repo')>(),sweepStaleJobs:vi.fn(),requeueVersionedParseFailures:vi.fn(),requeueStaleParseRpc:vi.fn(),backfillOrphanMints:vi.fn(),rescueStuckSeenTokens:vi.fn(),claimJobs:vi.fn(),countPendingJobs:vi.fn(),pendingCountsByType:vi.fn(),getRawEvent:vi.fn(),finishJob:vi.fn()}));
const db={} as AppDb;
const order:string[]=[];
let clock=100000;
const work=(name:string,ret:unknown)=>async()=>{order.push(name);clock+=10;return ret;};
beforeEach(()=>{
 vi.resetAllMocks();order.length=0;clock=100000;vi.spyOn(Date,'now').mockImplementation(()=>clock);
 vi.mocked(repo.sweepStaleJobs).mockImplementation(work('sweep',undefined) as never);
 vi.mocked(repo.requeueVersionedParseFailures).mockImplementation(work('versioned',0) as never);
 vi.mocked(repo.requeueStaleParseRpc).mockImplementation(work('stale',0) as never);
 vi.mocked(repo.backfillOrphanMints).mockImplementation(work('orphan',0) as never);
 vi.mocked(repo.rescueStuckSeenTokens).mockImplementation(work('rescue',0) as never);
 vi.mocked(repo.claimJobs).mockImplementation(work('claim',[]) as never);
 vi.mocked(repo.countPendingJobs).mockImplementation(work('pending',12) as never);
 vi.mocked(repo.pendingCountsByType).mockImplementation(work('types',{'parse_rpc':12}) as never);
});
afterEach(()=>vi.restoreAllMocks());
describe('parse timing is observational only',()=>{
 it('preserves all maintenance, claim ordering, exact result, and summary queries',async()=>{
   const baseline=await processQueue(db,12,200000);const expectedOrder=[...order];order.length=0;
   const timing=newQueueTiming();const observed=await processQueue(db,12,200000,{timing});
   expect(observed).toEqual(baseline);expect(order).toEqual(expectedOrder);
   expect(order).toEqual(['sweep','versioned','stale','orphan','rescue','claim','pending','types']);
   expect(timing).toMatchObject({sweepMs:10,versionedMs:10,staleMs:10,orphanMs:10,rescueMs:10,claimMs:10,claimCalls:1,summaryMs:20,rpcBlocked:false});
 });
 it('records elapsed maintenance even on throw and never proceeds to claim',async()=>{
   vi.mocked(repo.backfillOrphanMints).mockImplementationOnce(async()=>{clock+=123;throw new Error('fixture');});
   const timing=newQueueTiming();await expect(processQueue(db,12,200000,{timing})).rejects.toThrow('fixture');
   expect(timing.orphanMs).toBe(123);expect(timing.claimCalls).toBe(0);expect(repo.claimJobs).not.toHaveBeenCalled();
 });
 it('same job dispatch and completion with telemetry; no provider call for missing raw row',async()=>{
   vi.mocked(repo.claimJobs).mockImplementationOnce(work('claim',[{id:1,type:'parse_rpc',payload:{signature:'fixture'},attempts:1}]) as never);
   vi.mocked(repo.getRawEvent).mockImplementation(work('raw',undefined) as never);
   vi.mocked(repo.finishJob).mockImplementation(work('finish',undefined) as never);
   const timing=newQueueTiming();const out=await processQueue(db,12,200000,{timing,flush:false});
   expect(out).toMatchObject({claimed:1,done:1,released:0,failed:0});
   expect(timing.claimCalls).toBe(2);expect(timing.dispatchMs).toBe(20);expect(timing.flushMs).toBe(0);
   expect(repo.getRawEvent).toHaveBeenCalledTimes(1);expect(repo.finishJob).toHaveBeenCalledTimes(1);
 });
});

it('reserves each tenth RPC batch for catch-up even without telemetry',async()=>{
  for(let id=1;id<=21;id++){
    vi.mocked(repo.claimJobs).mockResolvedValueOnce([{id,type:'parse_rpc',payload:{signature:'fixture'},attempts:1}]);
  }
  vi.mocked(repo.getRawEvent).mockImplementation(work('raw',undefined) as never);
  const out=await processQueue(db,12,200000,{flush:false});
  expect(out.done).toBe(21);
  expect(vi.mocked(repo.claimJobs).mock.calls.flatMap((call,i)=>call[3]?[i+1]:[])).toEqual([10,20]);
});
