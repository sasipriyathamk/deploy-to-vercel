import {afterEach, describe, expect,it,vi} from "vitest";
const mock=vi.hoisted(()=>({db:vi.fn()}));
vi.mock("@/lib/db/index",()=>({getDatabase:mock.db}));
import {GET} from "@/app/api/health/route";
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();vi.clearAllMocks();});
describe("health is DB-only & proves effective flag",()=>{
 it("checks the same effective flag used by agent",async()=>{
   vi.stubEnv("KEEL_AI_FAIL_OPEN","false");
   const execute=vi.fn().mockResolvedValue({rows:[{runs:[],pending_by_type:{parse_rpc:3}}]});
   mock.db.mockResolvedValue({mode:"postgres",db:{execute}});
   const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
   const res=await GET();expect(res.status).toBe(200);expect(await res.json()).toMatchObject({ok:true,aiFailOpen:false,queue:{pending:3},priceDrift:null});
   expect(execute).toHaveBeenCalledTimes(1);expect(fetch).not.toHaveBeenCalled();
   vi.stubEnv("KEEL_AI_FAIL_OPEN","1");const unsafe=await GET();expect(unsafe.status).toBe(503);
   expect(await unsafe.json()).toMatchObject({ok:false,aiFailOpen:true});
 });
 it("fails closed with generic error rather than leaking connection details",async()=>{
   mock.db.mockRejectedValue(new Error("secret db password"));
   const res=await GET();expect(res.status).toBe(503);expect(JSON.stringify(await res.json())).not.toContain("secret");
 });
});
