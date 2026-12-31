import {sql} from "drizzle-orm";
import type {AppDb} from "@/lib/db";
import {asDate,asNumber,asRows} from "@/lib/db/rows";
const CHECK_CAP=100,WALLET_CAP=500;
const MIN=60_000,HOUR=60*MIN;
// The other fallback snapshots can carry liquidity or volume inherited from a previous pair. A direct DexScreener pair is the only proven common-field lane here.
const PROVIDERS=new Set(["dexscreener"]);
const ALLOWED_STAGES=new Set(["t0","t5","t15","t60","trade_recheck","revive","gain_refresh","recheck","live","gain_refresh_unavailable","delivery_refresh_unavailable","hourly_unavailable"]);
type RawCheck={id:unknown;stage:string;checked_at:unknown;passed:boolean|null;observed_at:unknown;price_at:unknown;price_clock_present:boolean;source:string|null;cap_origin:string|null;pool:string|null;dex:string|null;price:unknown;mc:unknown;liq:unknown;vol60:unknown;migrated:string|null};
type Quarantine={observed_at:unknown};
type Thesis={published_at:unknown;received_at:unknown};
type WalletCount={n:unknown;truncated:boolean;buys:unknown;sells:unknown;wallets:unknown;buyers:unknown;previous_buyers:unknown;parse_clock_unknown:unknown;previous_buys:unknown;previous_sells:unknown;previous_wallets:unknown;latest:unknown;latest_ingested:unknown};
type TokenAnchors={seenAt:number|null;lockAt:number|null;lockMc:number|null};
const date=(x:unknown)=>asDate(x)?.getTime()??null;
const timestamp=(x:unknown,now:number)=>{const t=date(x);return t!==null&&t>0&&t<=now?t:null};
const positive=(x:unknown)=>{const n=asNumber(x);return n!==null&&n>0?n:null};
const nonnegative=(x:unknown)=>{const n=asNumber(x);return n!==null&&n>=0?n:null};
function safeLabel(x:string|null){return x&&/^[A-Za-z0-9_.+ -]{1,35}$/.test(x)?x:"Unknown"}
export function inspectQuote(row:RawCheck,now:number,rejected:Set<number>){
 const observed=timestamp(row.observed_at,now),received=timestamp(row.checked_at,now);
 const priceAt=row.price_clock_present?timestamp(row.price_at,now):observed;
 const mc=positive(row.mc),price=positive(row.price);
 // Explicit origin, single provider and pool identity are required. FDV, synthetic supply and mixed fallback readings stay contextual only.
 if(observed===null||received===null||observed<now-72*HOUR||observed>received||priceAt!==observed||mc===null||price===null||
  !row.source||!PROVIDERS.has(row.source)||row.cap_origin!==row.source+".marketCap"||!row.pool||!row.dex||
  !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(row.pool)||rejected.has(observed))return null;
 return {observed,received,source:row.source,pool:row.pool,dex:row.dex,mc,price,liq:nonnegative(row.liq),vol60:nonnegative(row.vol60)};
}
type Quote=NonNullable<ReturnType<typeof inspectQuote>>;
function sameLane(a:Quote,b:Quote){return a.source===b.source&&a.pool===b.pool&&a.dex===b.dex}
function sameFields(a:Quote,b:Quote){return a.mc===b.mc&&a.price===b.price&&a.liq===b.liq&&a.vol60===b.vol60}
function change(a:number|null,b:number|null){const value=a!==null&&b!==null&&b>0?(a/b-1)*100:null;return value!==null&&Number.isFinite(value)?value:null}
type Event={at:number;received:number|null;label:string;detail:string};
function validAnchor(at:number|null,now:number){return at!==null&&Number.isFinite(at)&&at>0&&at<=now}
function marketReceipt(r:RawCheck){return r.source!==null||r.observed_at!==null||r.mc!==null||ALLOWED_STAGES.has(r.stage)}
export function summarizeObservations(rows:RawCheck[],quarantines:Quarantine[],theses:Thesis[]|null,wallet:WalletCount|null,anchors:TokenAnchors,now:number){
 const checkTruncated=rows.length>CHECK_CAP,quarantineTruncated=quarantines.length>CHECK_CAP;
 const rejected=new Set(quarantines.slice(0,CHECK_CAP).map(q=>timestamp(q.observed_at,now)).filter((t):t is number=>t!==null));
 const sample=rows.slice(0,CHECK_CAP).filter(r=>timestamp(r.checked_at,now)!==null);
 const ordered=[...sample].sort((a,b)=>date(b.checked_at)!-date(a.checked_at)!||Number(b.id)-Number(a.id));
 const events:Event[]=[];
 if(validAnchor(anchors.seenAt,now))events.push({at:anchors.seenAt!,received:null,label:"First seen",detail:"Earliest token timestamp retained by Keel."});
 if(validAnchor(anchors.lockAt,now))events.push({at:anchors.lockAt!,received:null,label:"Confidence lock recorded",detail:positive(anchors.lockMc)!==null?"Frozen entry market cap retained.":"Frozen entry market cap missing."});
 const firstT0=[...ordered].reverse().find(r=>r.stage==="t0");
 if(firstT0){const at=timestamp(firstT0.checked_at,now)!;events.push({at,received:null,label:"Earliest T0 receipt in sample",detail:firstT0.passed===true?"Recorded T0 pass (not a lock).":firstT0.passed===false?"Recorded T0 attempt did not pass.":"T0 outcome unknown."})}
 const latestRecheck=ordered.find(r=>ALLOWED_STAGES.has(r.stage)&&r.stage!=="t0");
 if(latestRecheck){const at=timestamp(latestRecheck.checked_at,now)!;events.push({at,received:null,label:"Latest recheck receipt",detail:"Recorded "+safeLabel(latestRecheck.stage)+"; completion does not imply eligibility."})}
 // A provider migration flag is a recorded observation, not the actual blockchain migration time.
 const migrated=[...ordered].reverse().find(r=>r.migrated==="true"&&r.dex&&r.source&&timestamp(r.observed_at,now)!==null&&timestamp(r.observed_at,now)!>=now-72*HOUR&&timestamp(r.observed_at,now)!<=timestamp(r.checked_at,now)!&&!rejected.has(timestamp(r.observed_at,now)!)&&!quarantineTruncated);
 if(migrated)events.push({at:timestamp(migrated.observed_at,now)!,received:timestamp(migrated.checked_at,now),label:"Migration evidence recorded",detail:"Provider flagged migrated · "+safeLabel(migrated.dex)+". Not exact migration time."});
 for(const t of (theses??[]).slice(0,3)){const pub=timestamp(t.published_at,now),receipt=timestamp(t.received_at,now);if(pub!==null&&receipt!==null&&pub<=receipt)events.push({at:pub,received:receipt,label:"FOMO thesis claim",detail:"Published claim subsequently received; not verified catalyst or cause."});}
 events.sort((a,b)=>a.at-b.at||a.label.localeCompare(b.label));
 const latestRow=ordered.find(marketReceipt)??null;
 let latest=latestRow&&!quarantineTruncated?inspectQuote(latestRow,now,rejected):null;
 const accepted=quarantineTruncated?[]:ordered.map(r=>inspectQuote(r,now,rejected)).filter((q):q is Quote=>q!==null);
 let comparison: {current:Quote;previous:Quote;peak:Quote;mcChange:number|null;liqChange:number|null;volChange:number|null;drawdown:number|null;count:number}|null=null;
 let comparablePeak:Quote|null=null;
 let issue:string|null=null;
 if(quarantineTruncated)issue="Quarantine ledger sample capped; market comparisons withheld.";
 else if(!latest)issue=latestRow?"Latest market receipt lacks comparable single-source pool/time/cap evidence or was quarantined.":"No retained market receipt in the 72h window.";
 else {
  const current=latest;
  const lane=accepted.filter(q=>sameLane(q,current)&&q.observed<=current.observed);
  const byTime=new Map<number,Quote>();const conflicts=new Set<number>();
  for(const q of lane){const prior=byTime.get(q.observed);if(prior&&!sameFields(q,prior))conflicts.add(q.observed);else if(!prior)byTime.set(q.observed,q)}
  const points=[...byTime.values()].filter(q=>!conflicts.has(q.observed)).sort((a,b)=>b.observed-a.observed);
  if(conflicts.has(latest.observed)||accepted.some(q=>q.observed===latest!.observed&&q.pool===latest!.pool&&q.mc!==latest!.mc)){issue="Same-time receipts disagree; current comparison withheld.";latest=null;}
  else if(accepted.some(q=>q.observed>current.observed))issue="Latest check used an older observation than another retained receipt; current comparison withheld.";
  else {
   comparablePeak=points.reduce<Quote|null>((p,q)=>p===null||q.mc>p.mc?q:p,null);
   const previous=points.find(q=>q.observed<current.observed);
   if(now-current.observed>15*MIN)issue="Latest comparable quote is older than 15 minutes; no current move stated.";
   else if(!previous||now-previous.observed>HOUR)issue="No distinct comparable previous quote within 60 minutes.";
   else if(comparablePeak)comparison={current,previous,peak:comparablePeak,mcChange:change(current.mc,previous.mc),liqChange:change(current.liq,previous.liq),volChange:change(current.vol60,previous.vol60),drawdown:change(current.mc,comparablePeak.mc),count:points.length};
  }
 }
 const walletCounts=wallet?{n:asNumber(wallet.n)??0,truncated:wallet.truncated===true,buys:asNumber(wallet.buys)??0,sells:asNumber(wallet.sells)??0,wallets:asNumber(wallet.wallets)??0,buyers:asNumber(wallet.buyers)??0,previousBuyers:asNumber(wallet.previous_buyers)??0,parseClockUnknown:asNumber(wallet.parse_clock_unknown)??0,previousBuys:asNumber(wallet.previous_buys)??0,previousSells:asNumber(wallet.previous_sells)??0,previousWallets:asNumber(wallet.previous_wallets)??0,latest:timestamp(wallet.latest,now),latestIngested:timestamp(wallet.latest_ingested,now)}:null;
 return {asOf:now,events,checkTruncated,quarantineTruncated,quarantined:rejected.size,latest,latestReceiptAt:latestRow?timestamp(latestRow.checked_at,now):null,comparison,comparablePeak,issue,walletCounts,recordedMigration:!!migrated,thesesUnavailable:theses===null,thesisReceipts:events.filter(e=>e.label==="FOMO thesis claim").length,checkCount:sample.length};
}
export type SmartObservations=ReturnType<typeof summarizeObservations>;
export async function loadSmartObservations(db:AppDb,mint:string,anchors:TokenAnchors,now=Date.now()){
 const at=new Date(now).toISOString(),since=new Date(now-72*HOUR).toISOString(),walletSince=new Date(now-2*HOUR).toISOString(),hourSince=new Date(now-HOUR).toISOString();
 const [checks,quarantines,theses,wallet]=await Promise.all([
 db.execute(sql`WITH recent AS MATERIALIZED (SELECT id,stage,checked_at,passed,COALESCE(payload->'snap',payload) AS snap FROM token_checks WHERE mint=${mint} AND checked_at BETWEEN ${since}::timestamptz AND ${at}::timestamptz ORDER BY checked_at DESC,id DESC LIMIT ${CHECK_CAP+1})
 SELECT id,stage,checked_at,passed,snap->>'observedAt' AS observed_at,snap->>'priceObservedAt' AS price_at,COALESCE(snap ? 'priceObservedAt',false) AS price_clock_present,snap->>'source' AS source,snap->>'capOrigin' AS cap_origin,snap->>'poolAddress' AS pool,snap->>'dexId' AS dex,snap->>'priceUsd' AS price,snap->>'mcapUsd' AS mc,snap->>'liqUsd' AS liq,snap->>'volH1' AS vol60,snap->>'migrated' AS migrated FROM recent ORDER BY checked_at DESC,id DESC LIMIT ${CHECK_CAP+1}`),
 db.execute(sql`SELECT observed_at FROM market_quote_quarantine WHERE mint=${mint} AND observed_at BETWEEN ${since}::timestamptz AND ${at}::timestamptz ORDER BY observed_at DESC,source LIMIT ${CHECK_CAP+1}`),
 db.execute(sql`SELECT published_at,received_at FROM keel_research_theses WHERE mint=${mint} AND received_at BETWEEN ${since}::timestamptz AND ${at}::timestamptz AND published_at<=received_at ORDER BY received_at DESC,thesis_id LIMIT 3`).catch(()=>null),
 db.execute(sql`WITH recent AS MATERIALIZED(SELECT e.signature,e.wallet,e.side,e.block_time,e.ingested_at,e.research_parsed_at FROM raw_events e JOIN wallets w ON w.address=e.wallet WHERE e.mint=${mint} AND e.block_time BETWEEN ${walletSince}::timestamptz AND ${at}::timestamptz AND e.block_time<=e.ingested_at AND e.ingested_at<=${at}::timestamptz AND (e.research_parsed_at IS NULL OR e.research_parsed_at<=${at}::timestamptz) AND e.err=false AND e.side IN('buy','sell') ORDER BY e.block_time DESC,e.signature LIMIT ${WALLET_CAP+1}), sample AS MATERIALIZED(SELECT * FROM recent ORDER BY block_time DESC,signature LIMIT ${WALLET_CAP})
 SELECT count(*)::int AS n,(SELECT count(*)>${WALLET_CAP} FROM recent) AS truncated,count(*) FILTER(WHERE side='buy' AND block_time>=${hourSince}::timestamptz)::int AS buys,count(*) FILTER(WHERE side='sell' AND block_time>=${hourSince}::timestamptz)::int AS sells,count(DISTINCT wallet) FILTER(WHERE block_time>=${hourSince}::timestamptz)::int AS wallets,count(DISTINCT wallet) FILTER(WHERE side='buy' AND block_time>=${hourSince}::timestamptz)::int AS buyers,count(DISTINCT wallet) FILTER(WHERE side='buy' AND block_time<${hourSince}::timestamptz)::int AS previous_buyers,count(*) FILTER(WHERE research_parsed_at IS NULL)::int AS parse_clock_unknown,count(*) FILTER(WHERE side='buy' AND block_time<${hourSince}::timestamptz)::int AS previous_buys,count(*) FILTER(WHERE side='sell' AND block_time<${hourSince}::timestamptz)::int AS previous_sells,count(DISTINCT wallet) FILTER(WHERE block_time<${hourSince}::timestamptz)::int AS previous_wallets,max(block_time) AS latest,max(ingested_at) AS latest_ingested FROM sample LIMIT 1`).catch(()=>null)
 ]);
 return summarizeObservations(asRows<RawCheck>(checks),asRows<Quarantine>(quarantines),theses===null?null:asRows<Thesis>(theses),asRows<WalletCount>(wallet)[0]??null,anchors,now);
}
export type {RawCheck,Thesis,WalletCount,TokenAnchors};
