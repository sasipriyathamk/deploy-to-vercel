import Link from "next/link";
import {BUY_PAGE_SIZE,type WalletBuyHistory,type WalletHistoryDays} from "@/lib/ui/wallet-participation";
import {gmgnWallet,istDateTime,short} from "@/lib/ui/format";
import {Tag} from "@/components/ui/bits";

function When({at}:{at:number|null}){return at===null?<>Unknown</>:<time dateTime={new Date(at).toISOString()}>{istDateTime(at)} IST</time>}
function lag(value:number|null){if(value===null)return "Unknown";return value<60?Math.round(value)+"s":value<3600?(value/60).toFixed(1)+"m":(value/3600).toFixed(1)+"h"}
function signed(value:number|null){return value===null?"Unknown":(value>0?"+":"")+value.toFixed(4)}
export function WalletBuyHistoryCard({mint,data,days,page,firstSource}:{mint:string;data:WalletBuyHistory|null;days:WalletHistoryDays;page:number;firstSource:string|null}){
 const href=(d:WalletHistoryDays,p:number)=>"/tokens/"+mint+"?view=evidence&walletWindow="+d+"&walletPage="+p+"#tracked-wallet-buys";
 return <section id="tracked-wallet-buys" className="card pad k-wallet-history" aria-labelledby="wallet-history-title">
  <div className="sec-h"><h2 id="wallet-history-title">Tracked wallet buys</h2><span className="dim">Stored buy receipts · historical</span></div>
  <nav className="p3-tabs" aria-label="Buyer history window">{([7,30,90] as const).map(d=><Link key={d} prefetch={false} href={href(d,1)} aria-current={d===days?"page":undefined}>{d}d</Link>)}</nav>
  {!data?<p role="status">Buyer receipts unavailable. No count inferred.</p>:<>
   <p className="dim">Event window <When at={data.from}/> → <When at={data.asOf}/> · records ingested and, when timestamped, parsed by as-of. Current retained snapshot, not a reconstruction of prior historical availability. Current directory membership shown, not current holdings.</p>
   <dl className="p3-coverage-metrics"><div><dt>Distinct buyers</dt><dd>{data.truncated?"≥":""}{data.totalWallets}</dd></div><div><dt>Buy receipts</dt><dd>{data.truncated?"≥":""}{data.totalBuyTx}</dd></div><div><dt>Enabled non-sniper buyers</dt><dd>{data.truncated?"≥":""}{data.intelSubset}</dd></div><div><dt>Sniper-source buyers</dt><dd>{data.truncated?"≥":""}{data.sniperWallets}</dd></div><div><dt>Disabled directory buyers</dt><dd>{data.truncated?"≥":""}{data.disabledWallets}</dd></div></dl>
   <p className="dim">Separate stored Intel count (all retained history; enabled non-sniper wallets): {data.storedIntel===null?"Not recorded":data.storedIntel} · updated <When at={data.intelUpdatedAt}/>. This window is not a new eligibility decision.</p>
   {data.truncated&&<p role="status">Newest {data.sampleN.toLocaleString("en-US")} retained buy receipts sampled. Counts are lower bounds, not complete history.</p>}
   {data.unknownEvidence>0&&<p role="status">{data.unknownEvidence} sampled receipts lack verified event time, successful status or directory membership, or fall outside the event window / parse cutoff. Excluded from dated buyer counts.</p>}
   {(data.parseClockUnknown>0||data.parseAfterCutoff>0)&&<p className="dim">{data.parseClockUnknown} included buy receipts have unknown parse time; their earlier availability cannot be reconstructed. {data.parseAfterCutoff} sampled receipts have a parse clock later than as-of and are not eligible for inclusion.</p>}
   <p className="dim">Each retained signature is one receipt; repeated buys by a wallet do not add distinct buyers. Sells, transfers and failed transactions do not count. The ingest model may not retain every wallet/mint leg. Source metadata records the parser receipt format, not necessarily the trade venue.</p>
   <p className="dim">Showing {data.rows.length?((page-1)*BUY_PAGE_SIZE+1)+"–"+((page-1)*BUY_PAGE_SIZE+data.rows.length):"0"} of {data.truncated?"at least ":""}{data.totalWallets} distinct retained buyers.</p>
   {data.rows.length?<div className="tbl-wrap"><table className="tbl"><thead><tr><th>Wallet / current state</th><th>Buy receipts</th><th>Event / ingest / parse (IST)</th><th className="r">Recorded SOL delta</th></tr></thead><tbody>
    {data.rows.map(r=><tr key={r.wallet}><td><a href={gmgnWallet(r.wallet)} target="_blank" rel="noreferrer"><b>{r.label}</b> <small className="dim mono">{short(r.wallet)}</small></a><br/><small>{r.enabled===true?"Enabled":r.enabled===false?"Disabled":"Unknown state"}{r.role==="sniper_source"?" · Sniper source":""}</small>{r.wallet===firstSource?<Tag kind="muted">Recorded discovery wallet</Tag>:null}</td>
     <td className="num">{r.buyTxCount}<br/><small className="dim">{r.rpcCount} RPC-format · {r.transferCount} transfer-format · {r.fallbackCount} fallback-format · {r.buyTxCount-r.rpcCount-r.transferCount-r.fallbackCount} unknown</small></td>
     <td><small>First <When at={r.firstBuyAt}/><br/>Last <When at={r.lastBuyAt}/><br/>Received <When at={r.lastIngestedAt}/><br/>Latest parsed <When at={r.lastParsedAt}/>{r.parseUnknown>0&&<> · {r.parseUnknown} unknown</>}<br/>Max known parse lag {lag(r.maxParseLagSeconds)}</small></td>
     <td className="r num">{signed(r.solDelta)}{r.solKnown!==r.buyTxCount?<small> ({r.solKnown}/{r.buyTxCount} known)</small>:null}</td>
    </tr>)}
   </tbody></table></div>:<p className="dim">{data.totalWallets?"No buyers on this page.":"No dated successful tracked-wallet buy receipts in this window."}</p>}
   <p className="dim">Recorded signed SOL delta sums known values on retained buy receipts only: native balance changes (or fallback SOL amounts), not SOL spent, WSOL/stablecoin quote cost, net holdings or profit. Missing values remain unknown.</p>
   <nav className="p3-pagination" aria-label="Buyer history pages">{page>1&&<Link prefetch={false} href={href(days,page-1)}>Previous</Link>}<span>Page {page}</span>{page*BUY_PAGE_SIZE<data.totalWallets&&<Link prefetch={false} href={href(days,page+1)}>Next</Link>}</nav>
  </>}
 </section>
}
