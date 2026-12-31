import {describe,it,expect,vi} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {PgDialect} from "drizzle-orm/pg-core";
import type {SQL} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {archiveCsvCell,archiveBool} from "@/lib/ui/legacy-archive-csv";
import {listStrongArchivePage} from "@/lib/v1/strong-entries";
import {GET as archiveCsv} from "@/app/api/v1/strong.csv/route";
import {GET as walletDirectory,POST as walletPost} from "@/app/api/v01/wallets/route";
const h=vi.hoisted(()=>({db:null as AppDb|null}));
vi.mock("@/lib/db/index",()=>({getDb:async()=>{if(!h.db)throw new Error("private fixture error");return h.db;}}));
describe("legacy historical scalar archive and wallet directory",()=>{
 it("quotes CRLF and formulas without changing numeric negatives or unknown booleans",()=>{
  for(const payload of ["=1+1"," +1","-1","@SUM(A1)","\tplain","\rnew","\nnew"])expect(archiveCsvCell(payload)).toContain("'");
  expect(archiveCsvCell(-12.5)).toBe("-12.5");expect(archiveCsvCell('a,"b"\r\nc')).toBe('"a,""b""\r\nc"');
  expect([archiveBool(null),archiveBool(false),archiveBool(true)]).toEqual(["Unknown","No","Yes"]);
 });
 it("Executes actual PGlite scalar archive and bounded search SQL, never selects raw payloads or all-time buys",async()=>{
  const pg=new PGlite(),local=drizzle(pg),dialect=new PgDialect(),queries:string[]=[];
  const fetch=vi.fn(()=>Promise.reject(Error("unexpected network")));vi.stubGlobal("fetch",fetch);
  try{
   await pg.exec(`CREATE SCHEMA pipzo; CREATE TABLE pipzo.strong_entries_v1(
      id integer,mint text,symbol text,strong_at timestamptz,lock_at timestamptz,entry_mcap_usd numeric,entry_liq_usd numeric,combined_score numeric,headline text,
      true_age_hours numeric,true_age_source text,run_phase text,leg_count int,drawdown_from_ath_pct numeric,drawdown_from_swing_high_pct numeric,hours_since_ath numeric,
      keel_confidence numeric,smart_wallet_count int,kol_count int,keel_safety numeric,keel_momentum numeric,keel_flow numeric,volume_1h_usd numeric,holder_count int,
      dev_total_launches int,dev_hold_pct numeric,dev_rugged_flag boolean,pushing_wallets text,max_multiple_after numeric,hit_1_5x boolean,hit_2x boolean,died boolean,last_mcap_usd numeric,
      outcome_updated_at timestamptz,max_at timestamptz,snapshot jsonb);
      INSERT INTO pipzo.strong_entries_v1(id,mint,symbol,strong_at,drawdown_from_ath_pct,outcome_updated_at,max_multiple_after,hit_2x,died,snapshot)
      SELECT i,'m'||i,CASE WHEN i=5001 THEN '=SUM(1,2)' ELSE 'symbol' END,now()-(5002-i)*interval '1 minute',-12.5,CASE WHEN i=5001 THEN NULL ELSE now()-interval '30 seconds' END,1,false,CASE WHEN i=5000 THEN NULL ELSE false END,'{"private":"never export"}'::jsonb FROM generate_series(1,5001)i;
      INSERT INTO pipzo.strong_entries_v1(id,mint,strong_at) VALUES(5002,'future-mint',now()+interval '1 day');
      CREATE TABLE public.wallets(address text,label text,enabled boolean,last_ingest_at timestamptz);
      INSERT INTO public.wallets SELECT 'w'||i,'wallet',true,now() FROM generate_series(1,40)i;
      CREATE TABLE pipzo.selected_wallets(address text,label text,notes text,enabled boolean,added_at timestamptz);
      INSERT INTO pipzo.selected_wallets VALUES('w1','wallet',null,true,now());`);
   h.db={execute:async(q:SQL)=>{const stmt=dialect.sqlToQuery(q);queries.push(stmt.sql);expect(stmt.sql.trim()).toMatch(/^SELECT\b/i);return local.execute(q);}} as unknown as AppDb;
   const p=await listStrongArchivePage(h.db,2);expect(p.scope).toMatchObject({limit:2,count:2,capped:true,basis:"historical_legacy_unvalidated"});expect(p.entries[0]).toMatchObject({mint:"m5001",maxMultiple:null,hit2:null,died:null,outcomeUpdatedAt:null});expect(p.entries[1]).toMatchObject({mint:"m5000",hit2:false,died:null,ddAth:-12.5});expect(p.entries[0]).not.toHaveProperty("snapshot");
   const csv=await archiveCsv();expect(csv.status).toBe(200);expect(csv.headers.get("X-Archive-Capped")).toBe("true");expect(csv.headers.get("X-Archive-Count")).toBe("5000");const content=await csv.text();expect(content).toContain("historical_legacy_unvalidated");expect(content).toContain("'=SUM(1,2)");expect(content).toContain(",-12.5,");expect(content).not.toContain("never export");expect(content).not.toContain("future-mint");expect(content).not.toContain("full_snapshot_json");
   const dir=await walletDirectory(new Request("https://fixture.invalid/api/v01/wallets?q=wallet"));const body=await dir.json();expect(body.scope).toMatchObject({capped:true,limit:35,buyerCount:"not_loaded",query:"wallet"});expect(body.available).toHaveLength(35);expect(body.selected[0]).not.toHaveProperty("buyMintCount");
   const none=await walletDirectory(new Request("https://fixture.invalid/api/v01/wallets?q="+"z".repeat(101)));const empty=await none.json();expect(empty.available).toEqual([]);expect(empty.scope.query).toHaveLength(100);expect(empty.scope.capped).toBe(false);
   expect(queries.some(q=>/SELECT\s+\*/i.test(q)||/\bsnapshot\b/.test(q)||/raw_events/.test(q))).toBe(false);expect(fetch).not.toHaveBeenCalled();
   h.db=null;const failure=await archiveCsv();expect(failure.status).toBe(503);expect(await failure.text()).toBe("Historical STRONG archive unavailable");const walletFailed=await walletDirectory(new Request("https://fixture.invalid/api/v01/wallets"));expect(walletFailed.status).toBe(500);expect(await walletFailed.json()).toEqual({error:"Failed to load wallets"});const denied=await walletPost(new Request("https://fixture.invalid/api/v01/wallets",{method:"POST",body:"{}"}));expect(denied.status).toBe(503);vi.stubEnv("KEEL_WRITE_PASSCODE","fixture-only");const missing=await walletPost(new Request("https://fixture.invalid/api/v01/wallets",{method:"POST",body:"{}"}));expect(missing.status).toBe(401);
  }finally{h.db=null;vi.unstubAllGlobals();vi.unstubAllEnvs();await pg.close();}
 },120000);
});
