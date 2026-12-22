/** Price-work ordering only: does not change eligibility, locks, confidence, history, or provider caps. */
export type PriceTarget={mint:string;lockedAt:Date|null;radarAt:Date|null;anchorAt:Date;lastPricedAt:Date|null;lastMcap:number|null};
const order=(a:PriceTarget,b:PriceTarget)=>(a.lastPricedAt?.getTime()??0)-(b.lastPricedAt?.getTime()??0)||Number(!!b.lockedAt)-Number(!!a.lockedAt)||a.mint.localeCompare(b.mint);
function rotated<T>(rows:readonly T[],n:number):T[]{const off=rows.length?n%rows.length:0;return [...rows.slice(off),...rows.slice(0,off)];}
export function orderPriceTargets<T extends PriceTarget>(universe:readonly T[],now:number,lockWindowHours:number):T[]{
  const extended=universe.filter(t=>t.radarAt&&now-t.radarAt.getTime()>lockWindowHours*3600000).sort(order);
  const old=new Set(extended);
  const recent=universe.filter(t=>!old.has(t)).sort(order);
  // Only older, explicitly sub-floor, non-lock watchers are deferred behind live work.
  // Unknown market cap is not dead; a locked loser remains in its normal lane.
  const low=recent.filter(t=>!t.lockedAt&&!t.radarAt&&t.lastMcap!=null&&t.lastMcap>0&&t.lastMcap<5000&&now-t.anchorAt.getTime()>3600000);
  const lowSet=new Set(low);
  const active=recent.filter(t=>!lowSet.has(t));
  const turn=Math.floor(now/60000);
  const leads=[...new Set([...extended.slice(0,6),...rotated(extended,turn).slice(0,6)])];
  const lowLeads=[...new Set([...low.slice(0,2),...rotated(low,turn).slice(0,2)])];
  const selected=new Set([...leads,...lowLeads]);
  return [...leads,...lowLeads,...active,...low.filter(t=>!selected.has(t)),...extended.filter(t=>!selected.has(t)).slice(0,30-leads.length)];
}
