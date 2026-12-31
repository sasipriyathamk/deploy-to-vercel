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
 it("reports only effective runtime switch booleans without extra reads",async()=>{
   vi.stubEnv("KEEL_AI_FAIL_OPEN","false");
   vi.stubEnv("NODE_ENV","production");vi.stubEnv("ENABLE_LOCAL_WORKER","");vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","");
   const execute=vi.fn().mockResolvedValue({rows:[{runs:[],pending_by_type:{}}]});
   mock.db.mockResolvedValue({mode:"postgres",db:{execute}});
   const fetch=vi.fn();vi.stubGlobal("fetch",fetch);
   const off=await GET();expect(off.status).toBe(200);expect(await off.json()).toMatchObject({webhookCutoverRawOnly:false,localWorkerEnabled:false});
   vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","1");
   const bridge=await GET();expect(bridge.status).toBe(200);expect(await bridge.json()).toMatchObject({webhookCutoverRawOnly:true,localWorkerEnabled:false});
   vi.stubEnv("ENABLE_LOCAL_WORKER","1");
   const worker=await GET();expect(await worker.json()).toMatchObject({webhookCutoverRawOnly:true,localWorkerEnabled:true});
   vi.stubEnv("NODE_ENV","development");vi.stubEnv("ENABLE_LOCAL_WORKER","0");vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","true");
   expect(await (await GET()).json()).toMatchObject({webhookCutoverRawOnly:false,localWorkerEnabled:true});
   expect(execute).toHaveBeenCalledTimes(4);expect(fetch).not.toHaveBeenCalled();
 });
 it("fails closed with generic error rather than leaking connection details",async()=>{
   vi.stubEnv("NODE_ENV","production");vi.stubEnv("ENABLE_LOCAL_WORKER","0");vi.stubEnv("KEEL_WEBHOOK_CUTOVER_RAW_ONLY","1");
   mock.db.mockRejectedValue(new Error("secret db password"));
   const res=await GET();expect(res.status).toBe(503);const body=await res.json();expect(body).toMatchObject({webhookCutoverRawOnly:true,localWorkerEnabled:false});expect(JSON.stringify(body)).not.toContain("secret");
 });
});
