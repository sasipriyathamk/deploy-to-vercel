import {PGlite} from "@electric-sql/pglite";
import {beforeAll,afterAll,describe,expect,it} from "vitest";
import {GAIN_SQL,GAIN_AT_SQL,GAIN_BASIS_SQL,PEAK_GAIN_SQL,HIT_2X_SQL,PRICE_OBS_SQL,MCAP_OBS_SQL} from "@/lib/conf80/book";
const db=new PGlite();
const anchor=new Date("2026-01-01T00:00:00Z"), at=(min:number)=>new Date(+anchor+min*60_000);
beforeAll(async()=>{
 await db.exec("CREATE TABLE c (locked_at timestamptz, current_receipt_at timestamptz, entry_price_usd float8, entry_mcap_usd float8, gain_pct float8, gain_observed_at timestamptz, gain_basis text, peak_gain_pct float8, peak_price_usd float8, peak_mcap_usd float8, hit_2x_at timestamptz); CREATE TABLE t(mint text,market_receipt jsonb,last_price_usd float8,last_mcap_usd float8,price_at timestamptz,mcap_at timestamptz);");
});
afterAll(async()=>db.close());
async function run(opts:{minute:number;receipt?:boolean;prior?:number;price?:number|null;mc?:number;mcClock?:number;entryPrice?:number|null;recordedHit?:number;capOrigin?:string;receivedMinute?:number;scope?:string}) {
 await db.exec("DELETE FROM t; DELETE FROM c;");
 const price=opts.price===undefined?2:opts.price,mc=opts.mc??200;
 await db.query("INSERT INTO c VALUES($1,$2,$3,100,20,$5,$6,30,1.3,130,$4)",[anchor,opts.prior!=null?at(opts.prior):null,opts.entryPrice===undefined?1:opts.entryPrice,opts.recordedHit!=null?at(opts.recordedHit):null,at(1),opts.entryPrice===null?"mcap":"price"]);
 const ts=at(opts.minute);
 const receipt={v:1,status:"valid",mint:"mint",baseMint:"mint",scope:opts.scope??"pool",pool:"fixture-pool",source:"dexscreener",clockKind:"provider_received",receivedAt:+at(opts.receivedMinute??opts.minute),capOrigin:opts.capOrigin??"dexscreener.marketCap",observedAt:+ts,fields:{price,mc,liq:9000}};
 await db.query("INSERT INTO t VALUES('mint',$1,$2,$3,$4,$5)",[opts.receipt===false?null:JSON.stringify(receipt),price,mc,price===null?null:ts,at(opts.mcClock??opts.minute)]);
 const {rows}=await db.query(`SELECT ${GAIN_SQL} gain,${GAIN_AT_SQL} gain_at,${GAIN_BASIS_SQL} gain_basis,${PEAK_GAIN_SQL} peak,${HIT_2X_SQL} hit,${PRICE_OBS_SQL} price_ok,${MCAP_OBS_SQL} mc_ok FROM c CROSS JOIN t`);
 return rows[0] as {gain:number;peak:number;hit:Date|null;price_ok:boolean|null;mc_ok:boolean};
}
describe("Conf80 ledger quote fencing",()=>{
 it("valid observed 2x uses exact clock, not update time",async()=>expect(await run({minute:5})).toMatchObject({gain:100,gain_at:at(5),gain_basis:"price",peak:100,hit:at(5),price_ok:true,mc_ok:true}));
 it("rejects before/equal lock, legacy receipt and duplicate prior",async()=>{
 for(const input of [{minute:-1},{minute:0},{minute:5,receipt:false},{minute:5,prior:5},{minute:4,prior:5}]) expect(await run(input)).toMatchObject({gain:20,peak:30,hit:null});
 });
 it("MC mismatched clock may not trigger cap-basis hit",async()=>expect(await run({minute:5,price:1.1,mcClock:20,entryPrice:null})).toMatchObject({gain:20,peak:30,hit:null,mc_ok:false}));
 it("FDV is display only, not a cap milestone",async()=>expect(await run({minute:5,price:1.1,entryPrice:null,capOrigin:"dexscreener.fdv"})).toMatchObject({gain:20,peak:30,hit:null,mc_ok:false}));
 it("keeps last price-basis gain when price is missing; MC event may be separately observed",async()=>expect(await run({minute:5,price:null})).toMatchObject({gain:20,gain_at:at(1),gain_basis:"price",peak:30,hit:at(5),price_ok:null}));
 it("invalid receipt scope and mismatched received clock cannot advance",async()=>{for(const input of [{minute:5,scope:"bad"},{minute:5,receivedMinute:10}])expect(await run(input)).toMatchObject({gain:20,peak:30,hit:null})});
 it("valid MC-only gain and milestone use MC clock",async()=>expect(await run({minute:5,entryPrice:null})).toMatchObject({gain:100,gain_at:at(5),gain_basis:"mcap",peak:100,hit:at(5)}));
 it("valid lower and unchanged gain still use their actual new observation clocks",async()=>{const lower=await run({minute:6,price:.8,mc:80});expect(lower.gain).toBeCloseTo(-20);expect(lower).toMatchObject({gain_at:at(6),gain_basis:"price",peak:30});expect(await run({minute:7,price:1.2,mc:120})).toMatchObject({gain_at:at(7),gain_basis:"price",peak:30})});
 it("never backfills hit based on old historical peak, preserves verified existing time",async()=>expect(await run({minute:5,price:1.1,mc:110,recordedHit:3})).toMatchObject({hit:at(3),peak:30}));
});
