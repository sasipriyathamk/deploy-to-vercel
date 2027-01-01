import Link from "next/link";
import {ArrowUpRight,TrendingUp,SlidersHorizontal,Bell,Search,Activity} from "lucide-react";
import {type TokenItem,RUNNER_LIMIT} from "@/lib/ui/data";
import {ago,gainPct,istTime,usd,xs} from "@/lib/ui/format";
import {TokenIdentity} from "./token-identity";
import {ConfBadge} from "./bits";
import {RunnerRefresh} from "./runner-refresh";

const tokenPath=(t:TokenItem)=>"/tokens/"+encodeURIComponent(t.mint);
const identity=(t:TokenItem)=>({mint:t.mint,symbol:t.symbol,name:t.name,image_url:t.image});
export function RunnersPreview({rows,now}:{rows:TokenItem[];now:number}){
 return <section className="runners-preview" aria-label="Running now">
   <header><div><h2><TrendingUp size={18} aria-hidden/> Running now</h2><p>Top {RUNNER_LIMIT} above lock entry · quotes within 2h</p></div><Link prefetch={false} href="/?lane=runners">View all {rows.length||RUNNER_LIMIT} <ArrowUpRight size={15}/></Link></header>
   {rows.length?<div className="runner-preview-list">{rows.slice(0,3).map((t,i)=><Link key={t.mint} href={tokenPath(t)} prefetch={false} className="runner-preview-card">
     <span className="runner-mini-rank">{i+1}</span><TokenIdentity row={identity(t)} size={32}/>
     <span className="runner-mini-gain"><strong>{xs(t.nowX)}</strong><small>{usd(t.mcap)} · {ago(t.priceAt,now)} ago</small></span>
   </Link>)}</div>:<p className="runner-empty">No qualifying recent quotes in the stored snapshot.</p>}
 </section>;
}
export function RunnersBoard({rows,now}:{rows:TokenItem[]|null;now:number}){
 const count=rows?.length??0;
 return <main className="runners-board">
   <RunnerRefresh/>
   <header className="runner-heading">
     <div><h1>Running now</h1><p>Top {RUNNER_LIMIT} tokens above their original lock market cap.</p><span className="runner-clock">Snapshot {istTime(now)} IST · refresh every 60s</span></div>
     <div className="runner-actions"><Link prefetch={false} href="/?lane=runners&view=graduated">Graduated after capture <ArrowUpRight size={15}/></Link><Link className="runner-primary" prefetch={false} href="/scores"><SlidersHorizontal size={17}/> Entry signals <ArrowUpRight size={15}/></Link><Link prefetch={false} href="/scores?view=alerts"><Bell size={16}/> Alert history</Link></div>
   </header>
   <div className="runner-directory"><form action="/" role="search"><input type="hidden" name="lane" value="discovery"/><Search size={16} aria-hidden/><input type="search" name="q" aria-label="Search all tracked tokens" placeholder="Search tracked tokens" maxLength={100}/><button type="submit">Search</button></form><Link prefetch={false} href="/?lane=discovery">All tracked tokens <ArrowUpRight size={14}/></Link></div>
   {rows===null?<div className="runner-empty" role="alert">Runner data unavailable. No results assumed.</div>:<>
    <div className="runner-board-metrics"><div><small>Qualifying rows shown</small><b>{count} / {RUNNER_LIMIT}</b></div><div><small>Leading current multiple</small><b>{xs(rows[0]?.nowX)}</b></div><div><small>Quote eligibility</small><b>≤ 2h</b></div></div>
    <div className="runner-board-note">Ranked by current MC ÷ lock MC. Entry band $11K–$15M. Runner performance is not an entry signal.</div>
    {count?<div className="runner-list" aria-label="Ranked runners">
     <div className="runner-list-head" aria-hidden><span>Rank / token</span><span>Entry MC</span><span>Current MC</span><span>Current gain</span><span>Recorded peak</span><span>Lock conf.</span><span>Research</span></div>
     {rows.map((t,i)=><article className="runner-row" key={t.mint} data-runner-rank={i+1}>
       <div className="runner-identity"><span className="runner-rank">{String(i+1).padStart(2,"0")}</span><Link prefetch={false} href={tokenPath(t)}><TokenIdentity row={identity(t)} size={39}/></Link></div>
       <div className="runner-cell"><small>Entry MC</small><b>{usd(t.lock?.entry)}</b><em>{ago(t.lock?.at,now)} ago</em></div>
       <div className="runner-cell"><small>Current MC</small><b>{usd(t.mcap)}</b><em>Quote {ago(t.priceAt,now)} ago</em></div>
       <div className="runner-cell runner-gain"><small>Current gain</small><b>{xs(t.nowX)}</b><em>{gainPct(t.nowX)}</em></div>
       <div className="runner-cell"><small>Recorded peak</small><b>{xs(t.peakX)}</b></div>
       <div className="runner-cell"><small>Lock confidence</small><ConfBadge conf={t.lock?.conf??null} title="Confidence at lock"/></div>
       <div className="runner-links"><Link prefetch={false} href={tokenPath(t)+"?view=evidence#theses"}>Theses <ArrowUpRight size={13}/></Link><Link prefetch={false} href={tokenPath(t)}>Details <ArrowUpRight size={13}/></Link></div>
     </article>)}
    </div>:<div className="runner-empty">No locked tokens with qualifying recent quotes above their entry.</div>}
   </>}
   <footer className="runner-footer"><Link prefetch={false} href="/scores/history">Lock history</Link><Link prefetch={false} href="/system"><Activity size={14}/> System health</Link><span>Manual review · real money OFF</span></footer>
 </main>;
}
