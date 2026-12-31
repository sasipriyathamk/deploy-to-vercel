import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {sql} from "drizzle-orm";
import {beforeAll,afterAll,it,expect,describe} from "vitest";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {claimJobs,finishJob,insertPolledPage,insertRawEvent} from "@/lib/db/repo";
import {asRows} from "@/lib/db/rows";
const client=new PGlite(),db=drizzle(client,{schema});
const wallet="fixture_wallet";
const rows=async(q:Parameters<typeof db.execute>[0])=>asRows<Record<string,unknown>>(await db.execute(q));
beforeAll(async()=>{
 await applyMigrations(db);
 await db.execute(sql`INSERT INTO wallets(address,label,enabled) VALUES(${wallet},'fixture',true)`);
 await client.exec(`CREATE FUNCTION fail_fixture_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
 BEGIN IF NEW.payload->>'signature'='fixture-fail' THEN RAISE EXCEPTION 'fixture crash'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER fixture_enqueue_failure BEFORE INSERT ON pipeline_jobs FOR EACH ROW EXECUTE FUNCTION fail_fixture_enqueue();`);
});
afterAll(async()=>client.close());
describe("atomic acquisition and generation",()=>{
 it("poll retains nonerror raw+job, error raw without job, and replay duplicates do not requeue",async()=>{
  expect(await insertPolledPage(db,wallet,[{signature:"a",blockTime:1700000000},{signature:"a"},{signature:"b",err:{error:1}}])).toEqual({signatures:2,queued:1});
  const [job]=await claimJobs(db,1,["parse_rpc"]);
  expect(job.payload.signature).toBe("a");await finishJob(db,job.id);
  expect(await insertPolledPage(db,wallet,[{signature:"a"},{signature:"b"}])).toEqual({signatures:0,queued:0});
  expect((await rows(sql`SELECT signature,err FROM raw_events ORDER BY signature`))).toEqual([{signature:"a",err:false},{signature:"b",err:true}]);
 });
 it("malformed signatures cannot poison valid rows or create empty jobs",async()=>{
  const malformed=[{signature:""},{signature:"valid-mixed"},{signature:null},{},{signature:7},null] as unknown as Parameters<typeof insertPolledPage>[2];
  expect(await insertPolledPage(db,wallet,malformed)).toEqual({signatures:1,queued:1});
  expect(await rows(sql`SELECT signature FROM raw_events WHERE signature IN ('','valid-mixed','7')`)).toEqual([{signature:"valid-mixed"}]);
  expect(await rows(sql`SELECT payload->>'signature' AS signature FROM pipeline_jobs WHERE payload->>'signature' IN ('','valid-mixed','7')`)).toEqual([{signature:"valid-mixed"}]);
 });
 it("if enqueue aborts, poll raw and wallet ingest write roll back together",async()=>{
  const [before]=await rows(sql`SELECT last_ingest_at FROM wallets WHERE address=${wallet}`);
  await expect(insertPolledPage(db,wallet,[{signature:"fixture-good"},{signature:"fixture-fail"}])).rejects.toThrow();
  expect(await rows(sql`SELECT signature FROM raw_events WHERE signature IN ('fixture-fail','fixture-good')`)).toEqual([]);
  expect(await rows(sql`SELECT id FROM pipeline_jobs WHERE payload->>'signature'='fixture-good'`)).toEqual([]);
  expect((await rows(sql`SELECT last_ingest_at FROM wallets WHERE address=${wallet}`))[0]).toEqual(before);
 });
 it("webhook raw+parse enqueue failure rolls raw write back",async()=>{
  const event={signature:"fixture-fail",slot:1,blockTime:new Date(),err:false,programs:[],source:null,wallet,mint:"fixture-mint",side:"buy" as const,solDelta:-1,tokenDelta:1,decimals:6,venue:{venue:null,graduated:false},raw:{}};
  await expect(insertRawEvent(db,event,"parse")).rejects.toThrow();
  expect(await rows(sql`SELECT signature FROM raw_events WHERE signature='fixture-fail'`)).toEqual([]);
 });
});
