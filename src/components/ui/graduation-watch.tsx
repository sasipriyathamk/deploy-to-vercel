import Link from "next/link";
import {ArrowUpRight,GitBranch,Activity} from "lucide-react";
import {type GraduationWatch,type GraduationToken} from "@/lib/graduation/watch";
import {TokenIdentity} from "./token-identity";
import {ConfBadge} from "./bits";
import {RunnerRefresh} from "./runner-refresh";
import {ago,istDateTime,istTime,usd} from "@/lib/ui/format";

const stateLabel=(s:GraduationToken["state"])=>({"market-ready":"Market floors met",surviving:"Above $5K · observing","low-mc":"Below $5K · low priority",stale:"Quote stale / unverified",archived:"Inactive / archived"})[s];
export function GraduationDetail({item:t,now}:{item:GraduationToken;now:number}){
 return <section className="card pad" aria-label="Graduation evidence"><div className="sec-h"><h2>Graduated after KEEL capture</h2><span className="dim">{stateLabel(t.state)}</span></div>
 <dl className="kv"><dt>KEEL capture</dt><dd>{istDateTime(t.seenAt)} IST</dd><dt>Observed curve</dt><dd>{istDateTime(t.curveAt)} IST · {t.curveVenue} · {usd(t.curveMc)} <small className="dim">({t.curveSource})</small></dd>
 <dt>First observed AMM</dt><dd>{istDateTime(t.ammAt)} IST · {t.ammVenue} · {usd(t.ammMc)} <small className="dim">({t.ammSource})</small></dd>
 <dt>Time since first AMM</dt><dd>{ago(t.ammAt,now)}</dd><dt>24h observation</dt><dd>{t.survived24h?"Recent MC ≥ $5K after 24h":"Not established"}</dd></dl>
 <p className="dim">Timestamped provider transition, not an exact on-chain migration time or an entry signal. Lock and alert gates remain unchanged.</p></section>;
}
export function GraduationBoard({data,now}:{data:GraduationWatch|null;now:number}){
 return <main className="runners-board"><RunnerRefresh/>
 <header className="runner-heading"><div><Link className="runner-back" href="/" prefetch={false}>← Running now</Link><h1>Graduated after capture</h1><p>Observed on a bonding curve before the first recorded AMM quote.</p><span className="runner-clock">Snapshot {istTime(data?.observedAt??now)} IST</span></div><div className="runner-actions"><Link className="runner-primary" href="/scores" prefetch={false}>Entry signals <ArrowUpRight size={16}/></Link></div></header>
 {!data?<div className="runner-empty" role="alert">Graduation evidence unavailable. No results assumed.</div>:<>
 <div className="runner-board-metrics"><div><small>Confirmed transitions</small><b>{data.total}</b></div><div><small>Current market floors met</small><b>{data.ready}</b></div><div><small>Observed alive after 24h</small><b>{data.survived24h}</b></div></div>
 <div className="runner-board-note">{data.alive} recent positive survivors · {data.unlocked} never locked ({data.unlockedReady} currently meet market floors) · {data.stale} stale/unverified · {data.low} below $5K · {data.archived} inactive/archived. Recent captures (7d) plus older active AMM candidates; up to 15 recent transitions and 15 observed 24h survivors, with spare slots filled. No automatic entries.</div>
 {data.rows.length?<div className="runner-list" aria-label="Graduation survivors"><div className="runner-list-head" aria-hidden><span>Token / status</span><span>Curve MC</span><span>AMM MC</span><span>Current MC</span><span>Liquidity</span><span>Confidence</span><span>Research</span></div>
 {data.rows.map(t=><article className="runner-row" key={t.mint}><div className="runner-identity"><Link href={"/tokens/"+t.mint} prefetch={false}><TokenIdentity row={t} size={39}/><small className="dim">{t.lockedAt?"Locked":"Not locked"} · {t.survived24h?"24h observed":stateLabel(t.state)}</small></Link></div>
 <div className="runner-cell"><small>Curve MC</small><b>{usd(t.curveMc)}</b><em>{istDateTime(t.curveAt)}</em></div>
 <div className="runner-cell"><small>AMM MC</small><b>{usd(t.ammMc)}</b><em>{ago(t.ammAt,now)} ago</em></div>
 <div className="runner-cell runner-gain"><small>Current MC</small><b>{usd(t.mc)}</b><em>{ago(t.quoteAt,now)} ago</em></div>
 <div className="runner-cell"><small>Liquidity</small><b>{usd(t.liq)}</b></div><div className="runner-cell"><small>Confidence</small><ConfBadge conf={t.confidence}/></div>
 <div className="runner-links"><Link href={"/tokens/"+t.mint+"?view=timeline"} prefetch={false}><GitBranch size={14}/> Timeline</Link><Link href={"/tokens/"+t.mint} prefetch={false}>Details <ArrowUpRight size={13}/></Link></div></article>)}</div>:<div className="runner-empty">No fresh surviving transition candidates in this scope.</div>}</>}
 <footer className="runner-footer"><Link href="/system" prefetch={false}><Activity size={14}/> System health</Link><span>Observation only · real money OFF</span></footer></main>;
}
