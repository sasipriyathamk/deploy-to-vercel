import {readFileSync} from "node:fs";
import {evaluatePipzoLocks} from "@/lib/v01/pipeline";
import {PGlite} from "@electric-sql/pglite";
import {drizzle} from "drizzle-orm/pglite";
import {sql} from "drizzle-orm";
import {afterAll,beforeAll,describe,expect,it} from "vitest";
import {applyMigrations} from "@/lib/db/migrate";
import * as schema from "@/lib/db/schema";
import {syncConf80} from "@/lib/conf80/book";
import {verifiedAnchorQuote,reviveFirstAlert} from "@/lib/pipeline";
import {parseDex,parseGecko} from "@/lib/capture/parsers";
import {snapshotFromPairs} from "@/lib/market";
import {snapshotFromJupiter,jupRowFrom,fillFromJupiter} from "@/lib/market-fallback";
import {marketReceipt,stampSnapshotReceipt,marketReceiptPatch} from "@/lib/logic/market-receipt.mjs";
import {cycle} from "@/lib/engine.mjs";
import {asRows} from "@/lib/db/rows";

describe("canonical receipt gate (local database)",()=>{
 const client=new PGlite();const db=drizzle(client,{schema});
 beforeAll(async()=>{await applyMigrations(db);await client.exec(readFileSync("db/pipzo-v01.sql","utf8"));await client.exec(readFileSync("db/pipzo-v01-pipeline.sql","utf8"))},30000);
 afterAll(async()=>{await client.close()});
 const add=async(mint:string,{mc=20000,clock=Date.now()-1000,rc=true,liq=9000,price=.00002,origin="dexscreener.marketCap",ins=0,share=null,full=false,receiptMc=mc,receiptPrice=price}: {mc?:number;clock?:number;rc?:boolean;liq?:number;price?:number;origin?:string;ins?:number;share?:number|null;full?:boolean;receiptMc?:number;receiptPrice?:number}={})=>{
   // Construct raw intentionally invalid future/identity JSON for negative SQL tests.
   const receipt={v:1,status:"valid",mint,baseMint:mint,pool:"pool",scope:"pool",source:"dexscreener",clockKind:"provider_received",observedAt:clock,receivedAt:clock,capOrigin:origin,fields:{price:receiptPrice,mc:receiptMc,liq,volH1:10000,changeH1:0}};
   await db.execute(sql`INSERT INTO tokens(mint,status,confidence,score,first_seen_at,last_checked_at,price_at,mcap_at,market_receipt,last_price_usd,last_mcap_usd,last_liq_usd,top10_pct,rug_insiders,insider_supply_pct,total_holders,rug_full_at,pair_created_at)
     VALUES(${mint},'watching',90,90,now()-interval '5 hours',now(),${new Date(clock)},${new Date(clock)},${rc?JSON.stringify(receipt):null}::jsonb,${price},${mc},${liq},20,${ins},${share},7897,CASE WHEN ${full} THEN now() END,now()-interval '5 hours')`);
 };
 it("no stale, future, mixed, approximate or completion-only fallback; preserves coherent edges",async()=>{
  await add("min-edge",{mc:11000});await add("max-edge",{mc:50000000});await add("above",{mc:50000001});await add("legacy",{rc:false});
  await add("old-clock",{clock:Date.now()-600000});await add("future",{clock:Date.now()+60000});await add("mixed",{receiptMc:51000000});await add("wrong-price",{receiptPrice:.00004});await add("fdv",{origin:"dexscreener.fdv"});
  await add("unknown-share",{ins:385,full:true});await add("known-share",{ins:385,share:22.5,full:true});await add("bad-share",{ins:385,share:30,full:true});
  await db.execute(sql`INSERT INTO capture_snapshots(mint,kind,status,completed_at,fields)VALUES('legacy','manual','done',now(), '{"mcap_usd":{"v":51000000,"s":"dex"}}'::jsonb)`);
  await syncConf80(db);
  const rows=asRows<Record<string,unknown>>(await db.execute(sql`SELECT mint,entry_mcap_usd,entry_market_receipt,entry_price_usd,entry_liq_usd,cur_mcap_usd FROM conf80_locks ORDER BY mint`));
  expect(rows.map(r=>r.mint)).toEqual(["known-share","max-edge","min-edge"]);
  for(const r of rows){expect(r.entry_market_receipt).toBeTruthy();expect(r.entry_mcap_usd).toBe(r.cur_mcap_usd);expect(r.entry_price_usd).toBe(.00002);expect(r.entry_liq_usd).toBe(9000)}
  const pending=asRows<Record<string,unknown>>(await db.execute(sql`SELECT reason FROM conf80_ready WHERE mint='unknown-share'`));
  expect(pending[0]?.reason).toBe("holders_pending");
  await db.execute(sql`UPDATE conf80_ready SET holders_pending_at=now()-interval '1 hour' WHERE mint='unknown-share'`);
  await syncConf80(db);
  expect(asRows(await db.execute(sql`SELECT mint FROM conf80_locks WHERE mint='unknown-share'`))).toHaveLength(0);
 },30000)
 it("legacy side-pipeline waits for genuine own receipt then locks within unchanged Conf80 bounds",async()=>{
   await db.execute(sql`INSERT INTO pipzo.tokens(mint,first_wallet,first_buy_at,last_price_usd,last_mcap_usd,last_liq_usd,price_at)
   VALUES ('min-edge','fixture',now()-interval '5 minutes',.00002,11000,9000,now())`);
   expect(await evaluatePipzoLocks(db)).toBe(0);
   await db.execute(sql`UPDATE pipzo.tokens p SET market_receipt=t.market_receipt,price_at=t.mcap_at FROM tokens t WHERE t.mint=p.mint AND p.mint='min-edge'`);
   expect(await evaluatePipzoLocks(db)).toBe(1);
   const r=asRows<Record<string,unknown>>(await db.execute(sql`SELECT entry_mcap_usd,entry_market_receipt FROM pipzo.tokens WHERE mint='min-edge'`))[0];
   expect(r?.entry_mcap_usd).toBe(11000);expect(r?.entry_market_receipt).toBeTruthy();
 })
});
describe("single source market provenance",()=>{
 const mint="mint-A",base={baseToken:{address:mint},quoteToken:{address:"SOL"},pairAddress:"pool-A",marketCap:20000,priceUsd:".00002",liquidity:{usd:0}};
 it("quote side never imports another token's data; other pool's cap not borrowed; true zero remains",()=>{
  const qs=snapshotFromPairs(mint,[{...base,baseToken:{address:"other"},quoteToken:{address:mint}}]);
  expect(qs).toMatchObject({priceUsd:null,mcapUsd:null,liqUsd:null,baseMint:null});
  const capture=parseDex(mint,[{...base,baseToken:{address:"other"},quoteToken:{address:mint}}]);
  expect(capture.mcap_usd).toBeUndefined();expect(capture.liq_usd).toBeUndefined();
  expect(parseGecko(mint,{data:{id:"solana_other",attributes:{price_usd:"1",market_cap_usd:"1000000"}}}).mcap_usd).toBeUndefined();
  const pair=snapshotFromPairs(mint,[{...base,marketCap:null,liquidity:{usd:10}},{...base,marketCap:900000,pairAddress:"other",liquidity:{usd:1}}]);
  expect(pair.mcapUsd).toBeNull();
  const stamped=stampSnapshotReceipt(snapshotFromPairs(mint,[base]),mint,"pool");
  expect(marketReceiptPatch(stamped,mint).marketReceipt?.fields.liq).toBe(0);
  const j=jupRowFrom({mcap:20000,usdPrice:.00002,liquidity:25000,graduatedPool:"pool-B"});
  expect(fillFromJupiter(stamped,j).liqUsd).toBe(0);
  const fallback=snapshotFromJupiter(stamped,jupRowFrom({mcap:22000}),mint);
  expect(fallback.priceUsd).toBeNull();expect(fallback.liqUsd).toBeNull();expect(fallback.marketReceipt?.scope).toBe("token");
  expect(marketReceiptPatch({...stamped,priceObservedAt:new Date(Date.now()-10000).toISOString()},mint).marketReceipt).toBeNull();
 })
 it("missing first quote is unknown; later verified fallback gives a genuine anchor and existing one is not rewritten",()=>{
  const now=new Date(),unverified=snapshotFromPairs(mint,[base]);
  expect(verifiedAnchorQuote(unverified,mint,now)).toEqual({priceUsd:null,mcapUsd:null});
  expect(reviveFirstAlert({firstAlertAt:null},verifiedAnchorQuote(unverified,mint,now),now)).toBeNull();
  const fallback=snapshotFromJupiter(unverified,jupRowFrom({mcap:22000,usdPrice:.000022,liquidity:9200}),mint);
  const later=new Date(Date.now()+1),quote=verifiedAnchorQuote(fallback,mint,later);
  expect(quote).toEqual({priceUsd:.000022,mcapUsd:22000});
  expect(reviveFirstAlert({firstAlertAt:null},quote,later)).toMatchObject({firstAlertPriceUsd:.000022,firstAlertMcapUsd:22000,firstAlertAt:later});
  expect(reviveFirstAlert({firstAlertAt:now},quote,later)).toBeNull();
 })
 it("actual Primary engine waits on pairless cached liquidity, admits full same-pool fresh secondary, and keeps AI failclosed",async()=>{
  const now=Date.now(),market={mint,pair:"pool-A",price:"0.00002",mc:"20000",age:60,buys:22,sells:9,volume:"17000",hour:10,change:5};
  const risk={mint,rugged:false,token:{mintAuthority:null,freezeAuthority:null,supply:10000},score_normalised:10,creator:"creator",graphInsidersDetected:0,topHolders:Array.from({length:10},(_,i)=>({owner:"holder-"+i,pct:1}))};
  let called=0;
  const api={quotes:async(_:unknown,d?:Record<string,string>)=>{if(d)d[mint]="NO_PAIR";return {}},secondary:async()=>({...market,liq:null}),cached:async()=>[{mint,origin:"tokens",ms:now-1000,liq:21000}],safety:async()=>risk,think:async()=>{called++;return {action:"SUPPORT",model:"fixture",reason:"fixture",risk:"fixture"}}};
  const intake=async()=>({rows:[{mint,source:"tracked",status:"Queued",wallets:1,attempt:1,lockId:"1"}],stats:{}});
  const prior=process.env.KEEL_AI_FAIL_OPEN;process.env.KEEL_AI_FAIL_OPEN="false";
  try {
   const q=await cycle({},now,intake as never,()=>api as never);expect(q.state.open).toHaveLength(0);expect(called).toBe(0);
   const good={...api,secondary:async()=>({...market,liq:"20000"})};
   const ok=await cycle({},now,intake as never,()=>good as never);expect(ok.state.open).toHaveLength(1);
   const noAI=await cycle({},now,intake as never,()=>({...good,think:async()=>null}) as never);expect(noAI.state.open).toHaveLength(0);
   const thin=await cycle({},now,intake as never,()=>({...good,secondary:async()=>({...market,liq:"8499.99"})}) as never);expect(thin.state.open).toHaveLength(0);
   const future=await cycle({},now,intake as never,()=>({...good,secondary:async()=>({...market,liq:"20000",receivedAt:Date.now()+60000})}) as never);expect(future.state.open).toHaveLength(0);
   const stale=await cycle({},now,intake as never,()=>({...good,secondary:async()=>({...market,liq:"20000",receivedAt:Date.now()-121000})}) as never);expect(stale.state.open).toHaveLength(0);
   const zero=await cycle({},now,intake as never,()=>({...good,quotes:async()=>({[mint]:{...market,price:.00002,mc:20000,liq:0,volume:17000,change:NaN}}),secondary:async()=>({...market,liq:"20000"})}) as never);expect(zero.state.open).toHaveLength(0);
   const wrongPool=await cycle({},now,intake as never,()=>({...good,quotes:async()=>({[mint]:{...market,price:.00002,mc:20000,liq:20000,volume:17000,change:NaN}}),secondary:async()=>({...market,pair:"pool-B",liq:"20000"})}) as never);expect(wrongPool.state.open).toHaveLength(0);
  }finally{if(prior===undefined)delete process.env.KEEL_AI_FAIL_OPEN;else process.env.KEEL_AI_FAIL_OPEN=prior}
 })
});
