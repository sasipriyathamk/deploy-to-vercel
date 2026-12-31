import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import type { AppDb } from '@/lib/db';
import { enabledWallets,markWalletPolled,dropStaleParseRpc,countPendingParseRpc,insertRawEvent,enqueueJob } from '@/lib/db/repo';
import { getSignatures,RateLimitError } from '@/lib/market';
import { pollWallets } from '@/lib/pipeline';
vi.mock('@/lib/db/repo',async orig=>({...await orig<typeof import('@/lib/db/repo')>(),enabledWallets:vi.fn(),markWalletPolled:vi.fn(),dropStaleParseRpc:vi.fn(),countPendingParseRpc:vi.fn(),insertRawEvent:vi.fn(),enqueueJob:vi.fn()}));
vi.mock('@/lib/market',async orig=>({...await orig<typeof import('@/lib/market')>(),getSignatures:vi.fn()}));
const db={} as AppDb;
const now=1_000_000;
const wallets=(n:number)=>Array.from({length:n},(_,i)=>({address:`wallet${i}`,label:'fixture',last_signature:'cursor',resume_before:null}));
const fixture=(n:number)=>vi.mocked(enabledWallets).mockResolvedValue(wallets(n));
beforeEach(()=>{
  vi.resetAllMocks();vi.spyOn(Date,'now').mockReturnValue(now);vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.mocked(dropStaleParseRpc).mockResolvedValue(0);vi.mocked(countPendingParseRpc).mockResolvedValue(0);
  vi.mocked(insertRawEvent).mockResolvedValue(true);vi.mocked(getSignatures).mockResolvedValue([]);
});
afterEach(()=>vi.restoreAllMocks());
describe('Phase4 additive wallet poll receipt coverage',()=>{
  it('317 selected; 297 non-rate-limit RPC failures remain visible, with 20 successful checkpoint completions',async()=>{
    fixture(317);vi.mocked(getSignatures).mockImplementation(async(_db,w)=>{if(Number(w.slice(6))<297)throw new Error('fixture stale cursor');return [];});
    const result=await pollWallets(db,317,{only:wallets(317).map(w=>w.address),concurrency:1,deadline:now+120_000});
    expect(result).toMatchObject({wallets:317,attempted:317,completed:20,failed:297,timedOut:0,rateLimited:0,skipped:0,partial:true});
    expect(markWalletPolled).toHaveBeenCalledTimes(317);expect(getSignatures).toHaveBeenCalledTimes(317);
  });
  it('reports rate-limit separately, counts subsequent unattempted wallets and preserves existing skip counts',async()=>{
    fixture(3);vi.mocked(getSignatures).mockRejectedValueOnce(new RateLimitError('rpc',30_000));
    const result=await pollWallets(db,3,{only:wallets(3).map(w=>w.address),concurrency:1,deadline:now+120_000});
    expect(result).toMatchObject({wallets:3,attempted:1,completed:0,failed:0,rateLimited:1,blockedBeforeStart:2,timedOut:0,skipped:3,blocked:true,partial:true});
    expect(getSignatures).toHaveBeenCalledTimes(1);expect(markWalletPolled).toHaveBeenCalledTimes(1);
  });
  it('budget no-start is not a healthy empty poll and makes no RPC call',async()=>{
    fixture(3);const result=await pollWallets(db,3,{only:wallets(3).map(w=>w.address),concurrency:1,deadline:now+1_000});
    expect(result).toMatchObject({wallets:3,attempted:0,completed:0,failed:0,timedOut:3,skipped:3,partial:true});
    expect(getSignatures).not.toHaveBeenCalled();expect(markWalletPolled).not.toHaveBeenCalled();
  });
  it('late successful legacy page still persists unchanged, explicitly records late completion and remaining timeouts',async()=>{
    fixture(2);vi.mocked(getSignatures).mockImplementationOnce(async()=>{vi.mocked(Date.now).mockReturnValue(now+121_000);return [{signature:'new',slot:1,blockTime:1}];});
    const result=await pollWallets(db,2,{only:wallets(2).map(w=>w.address),concurrency:1,deadline:now+120_000});
    expect(result).toMatchObject({wallets:2,attempted:1,completed:1,late:1,timedOut:1,signatures:1,queued:1,skipped:1,partial:true});
    expect(insertRawEvent).toHaveBeenCalledTimes(1);expect(enqueueJob).toHaveBeenCalledTimes(1);
    expect(markWalletPolled).toHaveBeenCalledWith(db,'wallet0','new',null,false);
  });
  it('clean, empty returned pages are successful checkpoints, not missing work',async()=>{
    fixture(2);const result=await pollWallets(db,2,{only:wallets(2).map(w=>w.address),concurrency:1,deadline:now+120_000});
    expect(result).toMatchObject({wallets:2,attempted:2,completed:2,failed:0,timedOut:0,late:0,partial:false,signatures:0});
    expect(markWalletPolled).toHaveBeenCalledTimes(2);
  });
});
