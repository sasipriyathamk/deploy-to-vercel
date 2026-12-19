/** Display-only, versioned narrative observations. No trading/lock decisions. */
import type { TavilyReport } from "./tavily";
import type { SocialProfileView, SourceNote } from "./types";
export type NarrativeInput = { source: string; id: string; author: string; text: string; at: number | null; mcap?: number | null; url?: string | null; claims?: unknown };
export type NarrativeLink = { url: string; kind: string; status: "unverified" | "observed" | "unavailable"; postIds: string[]; detail?: string };
export type NarrativeReport = {
  version: 1; observedAt: number; score: number | null; webSearch?: TavilyReport;
  parts: { breadth: number; participation: number; early: number; presence: number; evidence: number };
  keywords: { keyword: string; category: string; posts: number; authors: number; firstAt: number | null; beforeLock: number }[];
  feeds: { source: string; posts: number; authors: number; dated: number; beforeLock: number; firstAt: number | null }[];
  links: NarrativeLink[]; entities: string[]; observations: NarrativeInput[];
  profiles: { kind: string; present: boolean; match: string; points: number }[];
  coverage: { ok: number; error: number; skipped: number };
};
const groups: Record<string, string[]> = {
  technology: ["ai","artificial intelligence","agent","llm","open source","github","repository","framework","protocol","formal verification","compiler","benchmark","rattle","antt","anthropic","openai","claude","gemini","robotics","DePIN","privacy","zero knowledge","zk","quantum","toolchain","mainnet","testnet","audit","sdk","api","whitepaper"],
  influence: ["toly","anatoly yakovenko","elon","musk","cz","binance","vitalik","beff","aurelius","coin bureau","kol","influencer","endorsement","follows","retweeted","reposted","mentioned","spaces","interview","announcement","partnership","listing","official"],
  identity: ["og","original","first launch","original ca","contract address","same name","copycat","fake","legit","creator","deployer","dev wallet","cto","community takeover","team","renounced","verified"],
  tokenomics: ["burn","burned","buyback","creator fees","fee sharing","rewards","airdrop","staking","liquidity","lp locked","dex paid","dexscreener paid","boost","migration","graduate","bonding curve","raydium","pumpswap","treasury","donation","charity","toys for tots"],
  virality: ["viral","meme","tiktok","douyin","youtube","reddit","telegram","trending","trend","animal","bear","cat","dog","christmas","santa","holiday","seasonal","culture","celebrity","news","community","effective optimism"],
  market: ["volume","holders","smart money","whale","accumulation","buy pressure","sell pressure","dip","recovery","breakout","support","resistance","drawdown","ath","market cap","rotation","momentum","consolidation","cooling","bundled","sniper","insider","rug","dump"],
  promotion: ["moon","100x","50x","10x","send","god candle","guaranteed","easy money","don't sell","hold","buy now","fomo","ape","pump","shill","next runner","price target"],
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dictionaries = Object.entries(groups).flatMap(([category, values]) => values.map(value => ({ category, keyword: value.toLowerCase(), re: new RegExp("(^|[^\\p{L}\\p{N}_])"+escape(value)+"(?=$|[^\\p{L}\\p{N}_])", "iu") })));
function canonical(raw: string): {url:string;kind:string} | null {
  try {
    const u = new URL(raw.replace(/[.,!?;:)\]]+$/, ""));
    if(u.protocol !== "https:" || u.username || u.password || u.port) return null;
    const h = u.hostname.toLowerCase().replace(/^www\./,"");
    if (/^(x|twitter)\.com$/.test(h)) {
      const m = u.pathname.match(/^\/([\w]+)\/status\/(\d+)/);
      return m ? {url:"https://x.com/"+m[1]+"/status/"+m[2],kind:"x-post"} : {url:u.origin+u.pathname,kind:"x-profile"};
    }
    if(h==="solscan.io" && /^\/tx\/[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(u.pathname)) return {url:"https://solscan.io"+u.pathname,kind:"transaction"};
    if(h==="github.com") {const match=u.pathname.match(/^\/([\w.-]+)\/([\w.-]+)(?:\/|$)/);if(match)return {url:"https://github.com/"+match[1]+"/"+match[2].replace(/\.git$/,""),kind:"repository"};}
    if(h==="t.me" || h==="telegram.me") return {url:u.origin+u.pathname,kind:"telegram"};
    if(h==="youtube.com" || h==="youtu.be") return {url:"https://"+h+u.pathname+(u.searchParams.has("v")?"?v="+encodeURIComponent(u.searchParams.get("v")!):""),kind:"video"};
    return {url:u.origin+u.pathname,kind:"external"};
  }catch{return null}
}
export function buildNarrative(inputs: NarrativeInput[], profiles: SocialProfileView[], notes: SourceNote[], lockAt: number | null, observedAt: number, mint: string): NarrativeReport {
  const seen = new Set<string>(); const observations: NarrativeInput[] = [];
  for(const raw of inputs) {
    const text=raw.text.trim().slice(0,1500); if(!text) continue;
    const id=raw.source+":"+raw.id; if(seen.has(id)) continue; seen.add(id);
    observations.push({...raw, id, text, at: typeof raw.at==="number" && Number.isFinite(raw.at) && raw.at>0 && raw.at<=observedAt ? raw.at : null});
  }
  const before=(p:NarrativeInput)=>lockAt!==null && p.at!==null && p.at<=lockAt;
  const first=(ps:NarrativeInput[])=>ps.reduce<number|null>((a,p)=>p.at===null?a:a===null?p.at:Math.min(a,p.at),null);
  const authors=(ps:NarrativeInput[])=>new Set(ps.filter(p=>p.author && p.author.toLowerCase()!=="unknown").map(p=>p.source+":"+p.author.toLowerCase())).size;
  const keywords=dictionaries.flatMap(({keyword,category,re})=>{
    const hits=observations.filter(p=>re.test(p.text)); if(!hits.length)return [];
    return [{keyword,category,posts:hits.length,authors:authors(hits),firstAt:first(hits),beforeLock:hits.filter(before).length}];
  }).sort((a,b)=>b.authors-a.authors||b.posts-a.posts||a.keyword.localeCompare(b.keyword));
  const feeds=[...new Set(observations.map(p=>p.source))].map(source=>{
    const ps=observations.filter(p=>p.source===source);
    return {source,posts:ps.length,authors:authors(ps),dated:ps.filter(p=>p.at!==null).length,beforeLock:ps.filter(before).length,firstAt:first(ps)};
  });
  const linkMap=new Map<string,NarrativeLink>();const entities=new Set<string>();
  for(const p of observations){
    for(const mention of p.text.matchAll(/(?:^|\s)@([A-Za-z0-9_]{1,30})\b/g))entities.add("@"+mention[1].toLowerCase());
    for(const candidate of [...(p.text.match(/https:\/\/[^\s<>"']+/g)??[]),...(p.url?[p.url]:[])]){
      const l=canonical(candidate);if(!l)continue;
      const row=linkMap.get(l.url)??{...l,status:"unverified" as const,postIds:[]};
      if(!row.postIds.includes(p.id))row.postIds.push(p.id);
      linkMap.set(l.url,row);
    }
  }
  const presence=profiles.map(p=>({kind:p.kind,present:!!p.url,match:p.linkMatch,points:p.url? (p.linkMatch==="match"?5:3):0}));
  const parts={breadth:Math.min(30,new Set(keywords.filter(k=>k.category!=="promotion").map(k=>k.category)).size*5),
    participation:Math.min(30,authors(observations)*2),
    early:Math.min(15,authors(observations.filter(before))*3),
    presence:presence.reduce((n,p)=>n+p.points,0),
    evidence:Math.min(10,authors(observations.filter(p=>mint && p.text.split(/[^1-9A-HJ-NP-Za-km-z]+/).includes(mint)))*2)}; // exact-mint references, not independent claim confirmation
  const coverage={ok:notes.filter(n=>n.state==="ok").length,error:notes.filter(n=>n.state==="error").length,skipped:notes.filter(n=>n.state==="skipped").length};
  return {version:1,observedAt,score:observations.length||presence.some(p=>p.present)?Object.values(parts).reduce((a,b)=>a+b,0):null,parts,keywords,feeds,links:[...linkMap.values()],entities:[...entities].slice(0,150),observations,profiles:presence,coverage};
}

/** Check at most two exact repository references via GitHub's public API. Existence is NOT mint affiliation. */
export async function validateRepositories(report:NarrativeReport,fetchImpl:typeof fetch=fetch):Promise<void>{
  const candidates=report.links.filter(l=>l.kind==="repository").slice(0,2);
  await Promise.all(candidates.map(async link=>{
    const path=new URL(link.url).pathname.split("/").filter(Boolean);
    if(path.length!==2 || path.some(p=>!/^[A-Za-z0-9_.-]+$/.test(p) || p==="." || p===".."))return;
    try{
      const response=await fetchImpl("https://api.github.com/repos/"+path.map(encodeURIComponent).join("/"),{headers:{accept:"application/vnd.github+json","User-Agent":"Keel-Narrative-Research"},redirect:"error",signal:AbortSignal.timeout(3500),cache:"no-store"});
      if(!response.ok){link.status="unavailable";link.detail="GitHub HTTP "+response.status+"; not independently confirmed";return;}
      const result=await response.json() as {full_name?:string};
      if(result.full_name?.toLowerCase()===path.join("/").toLowerCase()){link.status="observed";link.detail="Repository existence confirmed; no token affiliation verified.";}
    }catch{link.status="unavailable";link.detail="Repository lookup unavailable.";}
  }));
}
