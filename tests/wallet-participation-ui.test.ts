import {describe,it,expect} from "vitest";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import {loadWalletBuyHistory,walletHistoryDays,walletHistoryPage,BUY_RECEIPT_CAP} from "@/lib/ui/wallet-participation";
import {briefWalletEvidence,buildBriefTimeline} from "@/lib/ui/research-brief";
const now=Date.parse("2026-12-31T14:40Z"),mint="sample",from=new Date(now-7*86400000).toISOString(),at=new Date(now).toISOString();
describe("bounded wallet buyer history",()=>{
 it("sanitizes window and page",()=>{
  expect(walletHistoryDays("7")).toBe(7);expect(walletHistoryDays("30")).toBe(30);expect(walletHistoryDays("90")).toBe(90);expect(walletHistoryDays("garbage")).toBe(90);
  for(const bad of [null,undefined,"0","NaN","Infinity","-1","1.2",[],{}])expect(walletHistoryPage(bad)).toBe(1);
  expect(walletHistoryPage("2")).toBe(2);expect(walletHistoryPage("1000000")).toBe(1000);
 });
 it("returns 25 true buyers across two deterministic pages; separates transactions, disabled/sniper, event and ingestion clocks, incomplete amounts and source formats",async()=>{
  const client=new PGlite();
  try{
   await client.exec(`
 CREATE TABLE wallets(address text primary key,label text,enabled boolean,role text);
 CREATE TABLE raw_events(signature text primary key,wallet text,mint text,side text,err boolean,block_time timestamptz,ingested_at timestamptz,sol_delta float8,raw_json jsonb,research_parsed_at timestamptz);
 CREATE TABLE multi_intel(mint text primary key,wallet_count integer,updated_at timestamptz);
 INSERT INTO wallets SELECT 'w'||i,'Wallet '||i,i<>3,CASE WHEN i=2 THEN 'sniper_source' ELSE 'main' END FROM generate_series(1,26) i;
 INSERT INTO multi_intel VALUES('sample',23,'2026-12-31 14:30Z');
 INSERT INTO raw_events SELECT 'buy'||i,'w'||i,'sample','buy',false,'2026-12-30 10:00Z'::timestamptz+i*interval '1 minute','2026-12-30 11:00Z',-1,'{"rpc":true}' FROM generate_series(1,25) i;
 INSERT INTO raw_events VALUES
 ('repeat','w1','sample','buy',false,'2026-12-30 12:00Z','2026-12-30 12:01Z',2,'{"tokenTransfers":[]}'),
 ('partial','w1','sample','buy',false,'2026-12-30 12:02Z','2026-12-30 12:03Z',NULL,'{"fallback":"fixture"}'),
 ('sell','w26','sample','sell',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',1,'{}'),
 ('transfer','w26','sample','transfer_in',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',0,'{}'),
 ('failed','w26','sample','buy',true,'2026-12-30 10:00Z','2026-12-30 10:01Z',-1,'{}'),
 ('unknownerr','w26','sample','buy',NULL,'2026-12-30 10:00Z','2026-12-30 10:01Z',-1,'{}'),
 ('unknownclock','w26','sample','buy',false,NULL,'2026-12-30 10:01Z',-1,'{}'),
 ('futureclock','w26','sample','buy',false,'2027-01-01 10:00Z','2026-12-30 10:01Z',-1,'{}'),
 ('mismatchedclock','w26','sample','buy',false,'2026-12-30 10:03Z','2026-12-30 10:01Z',-1,'{}'),
 ('late','w26','sample','buy',false,'2026-12-20 10:00Z','2026-12-30 10:01Z',-1,'{}'),
 ('missingdirectory','absent','sample','buy',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',-1,'{}'),
 ('futureingestion','w26','sample','buy',false,'2026-12-30 10:00Z','2027-01-01 10:01Z',-1,'{}'),
 ('differentmint','w26','other','buy',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',-1,'{}');
 INSERT INTO raw_events VALUES('buy1','w26','sample','buy',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',100,'{}') ON CONFLICT(signature) DO NOTHING;
 `);
  await client.query("INSERT INTO raw_events VALUES('boundary','w1','sample','buy',false,$1,$1,0,'{}'),('upper','w1','sample','buy',false,$2,$2,0,'{}')",[from,at]);
  await client.exec(`INSERT INTO raw_events VALUES('futureparse','w26','sample','buy',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',-1,'{}','2027-01-01 10:01Z');
  UPDATE raw_events SET research_parsed_at='2026-12-30 11:02Z' WHERE signature='buy1';
  UPDATE raw_events SET research_parsed_at='2026-12-30 12:02Z' WHERE signature='repeat';`);
  const db=drizzle(client,{schema});
  const one=await loadWalletBuyHistory(db,mint,7,1,now);
  expect(one).toMatchObject({totalWallets:25,totalBuyTx:29,intelSubset:23,disabledWallets:1,sniperWallets:1,unknownEvidence:7,parseAfterCutoff:1,parseClockUnknown:27,truncated:false,storedIntel:23});
  expect(one.rows).toHaveLength(20);
  const brief=briefWalletEvidence(one,7);expect(brief).toMatchObject({distinct:"25",buys:"29",enabledNonSniper:"23",earliest:{at:Date.parse(from),days:7}});
  expect(buildBriefTimeline({firstWallet:brief.earliest,lockAt:null,lockMc:null,hit2xAt:null,peakAt:null,peakMc:null,theses:[]})[0]).toMatchObject({label:"Earliest dated retained tracked-wallet buy",detail:"Event time · selected 7d window; not necessarily first on-chain buy"});
  expect(briefWalletEvidence({...one,rows:[{...one.rows[0]!,firstBuyAt:now+1}]},7).earliest).toBeNull();
  expect(briefWalletEvidence(null,90)).toMatchObject({distinct:"Unavailable",buys:"Unavailable",earliest:null});
  expect(one.rows[0]).toMatchObject({wallet:"w1",buyTxCount:5,solDelta:1,solKnown:4,rpcCount:1,transferCount:1,fallbackCount:1,parseUnknown:3,maxParseLagSeconds:120,lastParsedAt:Date.parse("2026-12-30T12:02Z"),firstBuyAt:Date.parse(from),lastBuyAt:now,lastIngestedAt:now});
  expect(one.rows.find(x=>x.wallet==="w2")).toMatchObject({role:"sniper_source",enabled:true});
  expect(one.rows.find(x=>x.wallet==="w3")).toMatchObject({enabled:false});
  const two=await loadWalletBuyHistory(db,mint,7,2,now);
  expect(briefWalletEvidence(two,7)).toMatchObject({distinct:"25",buys:"29",earliest:null});
  expect(two.rows).toHaveLength(5);expect(two.totalWallets).toBe(25);
  expect(new Set([...one.rows,...two.rows].map(x=>x.wallet)).size).toBe(25);
  const empty=await loadWalletBuyHistory(db,mint,7,3,now);expect(empty.rows).toEqual([]);expect(empty.totalWallets).toBe(25);
  const zero=await loadWalletBuyHistory(db,"empty",7,1,now);expect(briefWalletEvidence(zero,7)).toMatchObject({distinct:"0",buys:"0",earliest:null});expect(zero).toMatchObject({totalWallets:0,totalBuyTx:0,unknownEvidence:0,storedIntel:null,rows:[]});
  const longer=await loadWalletBuyHistory(db,mint,30,1,now);expect(longer.totalWallets).toBe(26); // prior event now enters window
  await client.exec(`INSERT INTO raw_events SELECT 'cap'||i,'w1','cap','buy',false,'2026-12-30 10:00Z','2026-12-30 10:01Z',NULL,'{}' FROM generate_series(1,${BUY_RECEIPT_CAP+1}) i`);
  const capped=await loadWalletBuyHistory(db,"cap",7,1,now);expect(capped).toMatchObject({truncated:true,sampleN:BUY_RECEIPT_CAP,totalWallets:1,totalBuyTx:BUY_RECEIPT_CAP});
  expect(briefWalletEvidence(capped,7)).toMatchObject({distinct:"≥1",buys:"≥10000",earliest:null});
  expect(capped.rows[0]).toMatchObject({solDelta:null,solKnown:0});
  }finally{await client.close()}
 });
});
