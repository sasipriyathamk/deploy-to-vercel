/** Read-only narrative workspace. No market, lock, confidence or trading policy decisions. */
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { asDate,asJson,asRows } from "@/lib/db/rows";
import { readCache,type ThesisLog } from "@/lib/fomo/theses";
import { buildNarrative,type NarrativeInput } from "@/lib/social-research/narrative";
import type { SocialReportView } from "@/lib/social-research/types";
import type { TokenSocialRow } from "@/lib/socials/store";
import { httpsLink } from "@/lib/socials/mentions";

export const QUALITATIVE_REVISION="qualitative-v2";
export type ThesisReceipt={id:string;handle:string;text:string;publishedAt:number|null;receivedAt:number|null;receiptKind:"archive"|"cache"|"social report";likes:number|null};
export type VerifyLink={url:string;label:string;kind:string;status:"project-listed"|"profile match"|"reference exists"|"unverified"|"unavailable"|"lookup";detail:string;receivedAt:number|null};
const validDate=(v:number|null|undefined,cutoff:number)=>typeof v==="number"&&v>0&&v<=cutoff?v:null;
const text=(v:unknown,max=500)=>typeof v==="string"?v.trim().slice(0,max):"";
const sourceKey=(v:string)=>v.toLowerCase().replace(/[^a-z0-9]/g,"");
const excluded=(v:string)=>/pumpfomo|deepnets/.test(sourceKey(v));

export async function loadThesisReceipts(db:AppDb,mint:string,cutoff=Date.now()):Promise<{items:ThesisReceipt[];cache:ThesisLog|null;available:boolean}>{
  const [archive,cache]=await Promise.all([
    db.execute(sql`SELECT thesis_id,published_at,received_at,evidence FROM keel_research_theses WHERE mint=${mint} AND received_at<=${new Date(cutoff).toISOString()}::timestamptz AND published_at<=${new Date(cutoff).toISOString()}::timestamptz ORDER BY published_at DESC LIMIT 90`).then(r=>asRows<Record<string,unknown>>(r)).catch(()=>null),
    readCache(db,mint).catch(()=>null)
  ]);
  const result=new Map<string,ThesisReceipt>();
  for(const r of archive??[]){const e=asJson<Record<string,unknown>>(r.evidence);const id=String(r.thesis_id);const t=text(e?.text);if(t)result.set(id,{id,handle:text(e?.handle,80)||"unknown",text:t,publishedAt:asDate(r.published_at)?.getTime()??null,receivedAt:asDate(r.received_at)?.getTime()??null,receiptKind:"archive",likes:typeof e?.likes==="number"?e.likes:null});}
  const validCache=cache&&cache.fetchedAt<=cutoff?cache:null;
  for(const t of validCache?.items??[]){if(!result.has(t.id)&&validDate(t.at,cutoff)&&text(t.text))result.set(t.id,{id:t.id,handle:text(t.handle,80)||"unknown",text:text(t.text),publishedAt:t.at,receivedAt:validCache!.fetchedAt,receiptKind:"cache",likes:t.likes});}
  return {items:[...result.values()].sort((a,b)=>(b.publishedAt??0)-(a.publishedAt??0)).slice(0,90),cache:validCache,available:archive!==null||validCache!==null};
}
function safeUrl(raw:string|null|undefined){const u=httpsLink(raw);if(!u||u.port||excluded(u.hostname))return null;return u.href;}
function linkKey(v:string){try{const u=new URL(v);return (u.hostname.toLowerCase().replace(/^www\./,"").replace(/^twitter\.com$/,"x.com")+u.pathname.replace(/\/$/,"")+u.search).toLowerCase();}catch{return v;}}
export function buildQualitativeWorkspace(mint:string,theses:ThesisReceipt[],social:TokenSocialRow|null,report:SocialReportView|null,lockAt:number|null,cutoff:number){
  const r=report&&report.fetchedAt<=cutoff?report:null;
  const soc=social&&((social.updatedAt??social.fetchedAt??0)<=cutoff)?social:null;
  const receipts=[...theses];
  // A manual FOMO report can contain older posts missing from the latest cache.
  const seen=new Set(receipts.map(t=>t.handle.toLowerCase()+"|"+t.text.trim().toLowerCase()));
  for(const t of r?.narrative?.observations??[]){if(sourceKey(t.source)!=="fomo"||!t.text||seen.has(t.author.toLowerCase()+"|"+t.text.trim().toLowerCase()))continue;seen.add(t.author.toLowerCase()+"|"+t.text.trim().toLowerCase());receipts.push({id:t.id,handle:t.author||"unknown",text:text(t.text),publishedAt:validDate(t.at,cutoff),receivedAt:r!.fetchedAt,receiptKind:"social report",likes:null});}
  const inputs:NarrativeInput[]=receipts.map(t=>({source:"FOMO",id:t.id,author:t.handle,text:t.text,at:t.publishedAt}));
  for(const [i,p] of (r?.posts??[]).entries())if(!p.tickerOnly&&p.cls!=="spam"&&p.text)inputs.push({source:p.platform,id:p.url??String(i),author:p.author??"unknown",text:text(p.text,1000),at:validDate(p.publishedAt,cutoff),url:p.url});
  const narrative=buildNarrative(inputs,r?.profiles??[],(r?.sources??[]).filter(x=>!excluded(x.source)),lockAt,cutoff,mint);
  const links=new Map<string,VerifyLink>();
  const rank:Record<VerifyLink["status"],number>={"unverified":0,"unavailable":1,"lookup":2,"project-listed":3,"reference exists":4,"profile match":5};
  const add=(raw:string|null|undefined,label:string,kind:string,status:VerifyLink["status"],detail:string,receivedAt:number|null)=>{
    const url=safeUrl(raw);if(!url)return;const key=linkKey(url);const existing=links.get(key);if(!existing||rank[status]>rank[existing.status])links.set(key,{url,label,kind,status,detail,receivedAt});
  };
  for(const [kind,url] of [["X",soc?.twitterUrl],["Telegram",soc?.telegram],["Website",soc?.website]] as const){add(url,kind,"project", "project-listed","Listed in token metadata; ownership and claims not independently confirmed.",soc?.updatedAt??soc?.fetchedAt??null);}
  for(const p of r?.profiles??[]){add(p.url,p.kind,"profile",p.linkMatch==="match"?"profile match":"unverified",p.linkMatch==="match"?"Saved profile link matched the token-associated link; not proof of ownership.":"Saved profile check: "+p.linkMatch,r!.fetchedAt);}
  for(const l of narrative.links){const saved=r?.narrative?.links.find(x=>linkKey(x.url)===linkKey(l.url));const receipt=l.postIds.some(id=>id.startsWith("FOMO:"))?receipts.find(t=>l.postIds.includes("FOMO:"+t.id))?.receivedAt??null:r?.fetchedAt??null;add(l.url,l.kind.replaceAll("-"," "),l.kind,saved?.status==="observed"?"reference exists":saved?.status==="unavailable"?"unavailable":"unverified",saved?.status==="observed"?"Saved check confirmed the referenced resource exists, not its affiliation with the token.":"Mentioned in retained evidence; claim not independently confirmed.",receipt);}
  for(const l of r?.narrative?.webSearch?.results??[])add(l.url,text(l.title,100)||"Web result","web", "unverified",l.exactMint?"Search result mentions the exact mint; claim not verified.":"Search result; token association unverified.",r!.fetchedAt);
  for(const [label,url] of [["Solscan",`https://solscan.io/token/${mint}`],["GMGN",`https://gmgn.ai/sol/token/${mint}`],["DexScreener",`https://dexscreener.com/solana/${mint}`],...(mint.endsWith("pump")?[["Pump.fun",`https://pump.fun/coin/${mint}`]]:[])] as string[][])add(url,label,"explorer","lookup","Mint lookup; not a verified claim.",null);
  return {description:text(soc?.description,1000)||null,metadataAt:soc?.updatedAt??soc?.fetchedAt??null,reportAt:r?.fetchedAt??null,
    theses:receipts.sort((a,b)=>(b.publishedAt??0)-(a.publishedAt??0)).slice(0,90),keywords:narrative.keywords.filter(k=>k.category!=="market"),feeds:narrative.feeds,entities:narrative.entities,links:[...links.values()].slice(0,100),posts:(r?.posts??[]).filter(p=>p.text).slice(0,40),profiles:r?.profiles??[],sources:(r?.sources??[]).filter(x=>!excluded(x.source)),webResults:r?.narrative?.webSearch?.results??[]};
}
export type QualitativeWorkspace=ReturnType<typeof buildQualitativeWorkspace>;

// Give the qualitative model only sentences that do not refer to market price/volume or trading targets.
// The original claims remain visible in the evidence log.
const trading=/\b(mcap|market\s*cap|volume|liq(?:uidity)?|price|chart|ath|drawdown|buy|sell|pump|dump|[0-9]+\s*x|\d+\s*(?:k|m|b)\s*(?:mc|cap))\b|\$\s*\d/i;
export function qualitativeText(raw:string,max=500){return raw.split(/(?<=[.!?])\s+|\n+/).filter(s=>!trading.test(s)).join(" ").trim().slice(0,max);}
export function qualitativeEvidence(w:QualitativeWorkspace,identity:{symbol:string;name:string}){
  return [
    {id:"identity",data:{...identity,description:qualitativeText(w.description??""),metadataAt:w.metadataAt}},
    {id:"fomo",data:w.theses.slice(0,12).map(t=>({id:t.id,author:t.handle,publishedAt:t.publishedAt,receivedAt:t.receivedAt,receiptKind:t.receiptKind,claim:qualitativeText(t.text)})).filter(t=>t.claim)},
    {id:"social_posts",data:w.posts.filter(p=>!p.tickerOnly&&p.cls!=="spam").slice(0,10).map(p=>({platform:p.platform,author:p.author,claim:qualitativeText(p.text),publishedAt:p.publishedAt,receivedAt:w.reportAt,url:safeUrl(p.url),class:p.cls})).filter(p=>p.claim)},
    {id:"project_links",data:w.links.filter(l=>l.kind!=="explorer").slice(0,20)},
    {id:"keywords",data:w.keywords.filter(k=>!trading.test(k.keyword)&&k.category!=="promotion").slice(0,24)},
    {id:"profiles",data:w.profiles.map(p=>({kind:p.kind,link:safeUrl(p.url),bio:qualitativeText(p.bio??""),match:p.linkMatch,redFlags:p.redFlags.map(x=>qualitativeText(x)).filter(Boolean),receivedAt:w.reportAt}))},
    {id:"web_results",data:w.webResults.slice(0,5).map(p=>({url:safeUrl(p.url),claim:qualitativeText(p.snippet),exactMint:p.exactMint,receivedAt:w.reportAt})).filter(p=>p.url&&p.claim)},
  ];
}
