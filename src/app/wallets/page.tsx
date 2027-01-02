import {TokenIdentity} from "@/components/ui/token-identity";
import Link from "next/link";
import {getDb} from "@/lib/db";
import {isSolanaAddress} from "@/lib/logic/address";
import {loadWallets,loadWalletActivity,loadWalletPollCounts,pageOf} from "@/lib/ui/phase3";
import {Empty,Frame,Pager,Stamp} from "@/components/phase3/workspace";
export const dynamic="force-dynamic";
export default async function WalletsPage({searchParams}:{searchParams:Promise<Record<string,string|undefined>>}){
const sp=await searchParams,q=typeof sp.q==="string"?sp.q.slice(0,100):"",page=pageOf(sp.page),wallet=typeof sp.wallet==="string"&&isSolanaAddress(sp.wallet)?sp.wallet:null;
const data=await getDb().then(async db=>({list:await loadWallets(db,page,q),counts:await loadWalletPollCounts(db),activity:wallet?await loadWalletActivity(db,wallet):null})).catch(()=>null);
return <Frame title="Tracked wallets" eyebrow="Collection" description="Primary wallets poll every cycle, secondary catalysts every 15 minutes, reserve wallets retain historical participation without routine polling.">
<form className="p3-form" action="/wallets"><label>Find wallet<input name="q" defaultValue={q} placeholder="Label or exact address"/></label><button>Search</button></form>
{!data?<Empty>Wallet records unavailable.</Empty>:<>{data.counts&&<div className="p3-grid">{[["Primary",data.counts.primary],["Catalysts",data.counts.secondary],["Reserve",data.counts.reserve]].map(([label,count])=><section className="p3-panel" key={label}><small>{label}</small><h2>{count}</h2></section>)}</div>}{data.activity&&<section className="p3-panel"><h2>Recent recorded buys · last 7 days</h2><p className="p3-muted">{wallet}</p>{data.activity.length?data.activity.map((r,i)=><p key={i}><Link prefetch={false} href={"/tokens/"+r.mint}><TokenIdentity row={r}/></Link> · <Stamp value={r.block_time}/> · ingested <Stamp value={r.ingested_at}/></p>):<p>None recorded in this window.</p>}<Link prefetch={false} href="/wallets">Close</Link></section>}
<div className="p3-grid">{data.list.rows.map(w=><Link prefetch={false} className="p3-panel" key={w.address} href={"/wallets?"+new URLSearchParams({q,page:String(page),wallet:w.address})}><div className="p3-row"><h2>{w.label||"Tracked wallet"}</h2><span className="p3-tag">{!w.enabled?"Disabled":w.poll_tier==="primary"?"Primary · continuous":w.poll_tier==="secondary"?"Catalyst · 15m":"Reserve · paused"}</span></div><p className="p3-address">{w.address}</p><small>Last poll · <Stamp value={w.last_polled_at}/></small><br/>{w.resume_before&&<small> · Catch-up pending</small>}<small>Last ingestion · <Stamp value={w.last_ingest_at}/></small></Link>)}</div>{!data.list.rows.length&&<Empty>No matching tracked wallet.</Empty>}<Pager path="/wallets" page={page} more={data.list.more} params={{q}}/></>}
</Frame>}
