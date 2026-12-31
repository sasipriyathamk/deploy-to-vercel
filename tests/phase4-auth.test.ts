import { afterEach,describe,expect,it,vi } from 'vitest';
import { GET } from '@/app/api/cron/pipeline-stage/route';
import { getDb } from '@/lib/db/index';
vi.mock('@/lib/db/index',async importOriginal=>({...await importOriginal<typeof import('@/lib/db/index')>(),getDb:vi.fn()}));
const setup=()=>{vi.stubEnv('CRON_SECRET','fixture-only');vi.stubEnv('VERCEL_ENV','production');vi.stubEnv('KEEL_PHASE4_PIPELINE','0');vi.stubEnv('KEEL_PHASE4_LEGACY_DRAINED','0');};
afterEach(()=>vi.unstubAllEnvs());
describe('Phase4 activation barrier',()=>{
  it('rejects unauthenticated and bearer-only requests before DB work',async()=>{
    setup();
    expect((await GET(new Request('https://example.invalid/api/cron/pipeline-stage'))).status).toBe(401);
    expect((await GET(new Request('https://example.invalid/api/cron/pipeline-stage',{headers:{authorization:'Bearer fixture-only'}}))).status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });
  it('disabled even for authenticated scheduler, no DB work',async()=>{
    setup();
    expect((await GET(new Request('https://example.invalid/api/cron/pipeline-stage',{headers:{authorization:'Bearer fixture-only','x-keel-cron-kick':'fixture-only'}}))).status).toBe(409);
    expect(getDb).not.toHaveBeenCalled();
    vi.stubEnv('KEEL_PHASE4_PIPELINE','1');
    expect((await GET(new Request('https://example.invalid/api/cron/pipeline-stage',{headers:{authorization:'Bearer fixture-only','x-keel-cron-kick':'fixture-only'}}))).status).toBe(409);
    expect(getDb).not.toHaveBeenCalled();
  });
});
